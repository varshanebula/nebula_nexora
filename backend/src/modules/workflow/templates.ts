import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { db } from '../../shared/db.js';
import { AppError, notFound } from '../../shared/errors.js';

const taskSchema = z.object({
  /** Client-side key, used only to express dependencies inside this request. */
  key: z.string().min(1),
  title: z.string().trim().min(3, 'Give the task a title.').max(160),
  description: z.string().trim().max(1000).nullish().transform((v) => v || null),
  ownerRole: z.enum(['HR', 'IT', 'MANAGER', 'SECURITY', 'EMPLOYEE', 'SUCCESSOR', 'PAYROLL']),
  dueOffsetDays: z.number().int().min(-120).max(120),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).default('MEDIUM'),
  isCritical: z.boolean().default(false),
  requiresEvidence: z.boolean().default(false),
  requiresApproval: z.boolean().default(false),
  gate: z.enum(['NONE', 'RESPONSIBILITY_PLAN', 'HANDOVER_VALIDATION', 'ACCESS_REVIEW', 'ACCESS_CHANGES', 'ASSET_RETURN', 'DETAILS_SUBMITTED', 'DETAILS_VERIFIED', 'KNOWLEDGE_CAPTURED', 'SETTLEMENT_APPROVED', 'SALARY_SET']).default('NONE'),
  dependsOn: z.array(z.string()).default([]),
});

const templateInput = z.object({
  name: z.string().trim().min(3, 'Give the template a name.').max(80),
  description: z.string().trim().max(400).nullish().transform((v) => v || null),
  transitionType: z.enum(['ONBOARDING', 'INTERNAL', 'OFFBOARDING']),
  departmentId: z.string().nullish().transform((v) => v || null),
  isActive: z.boolean().default(true),
  tasks: z.array(taskSchema).min(1, 'Add at least one task.').max(60),
});
type TemplateInput = z.infer<typeof templateInput>;

const invalid = (message: string) => new AppError(400, 'VALIDATION_ERROR', message, { fields: { tasks: message } });

/** Dependencies must point at tasks in this template and must not form a loop. */
function validateGraph(tasks: TemplateInput['tasks']) {
  const keys = new Set(tasks.map((t) => t.key));
  if (keys.size !== tasks.length) throw invalid('Task keys must be unique.');
  const graph = new Map(tasks.map((t) => [t.key, t.dependsOn]));
  for (const t of tasks) {
    for (const d of t.dependsOn) if (!keys.has(d) || d === t.key) throw invalid(`“${t.title}” depends on a task that is not in this template.`);
  }
  const state = new Map<string, 1 | 2>(); // 1 = visiting, 2 = done
  const visit = (key: string, title: string) => {
    if (state.get(key) === 2) return;
    if (state.get(key) === 1) throw invalid(`The dependencies around “${title}” form a loop.`);
    state.set(key, 1);
    for (const d of graph.get(key) ?? []) visit(d, title);
    state.set(key, 2);
  };
  for (const t of tasks) visit(t.key, t.title);
}

async function saveTasks(tx: Parameters<Parameters<typeof db.$transaction>[0]>[0], templateId: string, tasks: TemplateInput['tasks']) {
  await tx.workflowTemplateTask.deleteMany({ where: { templateId } });
  const ids = new Map<string, string>();
  for (const [i, { key, dependsOn: _d, ...t }] of tasks.entries()) {
    ids.set(key, (await tx.workflowTemplateTask.create({ data: { ...t, templateId, sortOrder: i } })).id);
  }
  const deps = tasks.flatMap((t) => t.dependsOn.map((d) => ({ taskId: ids.get(t.key)!, dependsOnTaskId: ids.get(d)! })));
  if (deps.length) await tx.templateTaskDependency.createMany({ data: deps });
}

export async function templateRoutes(app: FastifyInstance) {
  const manage = { preHandler: requirePermission('templates:manage') };
  // Anyone who can create transitions needs to read templates to pick one.
  const read = { preHandler: requirePermission('transitions:create') };
  const idParam = z.object({ id: z.string() });

  app.get('/templates', read, async (req) => {
    const { type } = z.object({ type: z.enum(['ONBOARDING', 'INTERNAL', 'OFFBOARDING']).optional() }).parse(req.query);
    const rows = await db.workflowTemplate.findMany({
      where: { organizationId: req.user.organizationId, ...(type ? { transitionType: type } : {}) },
      include: { department: { select: { name: true } }, tasks: { select: { ownerRole: true, isCritical: true } }, _count: { select: { workflows: true } } },
      orderBy: [{ transitionType: 'asc' }, { name: 'asc' }],
    });
    return rows.map((t) => ({
      id: t.id, name: t.name, description: t.description, transitionType: t.transitionType, isActive: t.isActive, updatedAt: t.updatedAt,
      department: t.department?.name ?? null,
      taskCount: t.tasks.length,
      criticalCount: t.tasks.filter((x) => x.isCritical).length,
      ownerRoles: [...new Set(t.tasks.map((x) => x.ownerRole))],
      usedBy: t._count.workflows,
    }));
  });

  app.get('/templates/:id', read, async (req) => {
    const { id } = idParam.parse(req.params);
    const t = await db.workflowTemplate.findFirst({
      where: { id, organizationId: req.user.organizationId },
      include: { tasks: { include: { dependencies: { select: { dependsOnTaskId: true }, orderBy: { dependsOnTaskId: 'asc' } } }, orderBy: { sortOrder: 'asc' } }, _count: { select: { workflows: true } } },
    });
    if (!t) throw notFound('Template');
    return {
      id: t.id, name: t.name, description: t.description, transitionType: t.transitionType, departmentId: t.departmentId, isActive: t.isActive, usedBy: t._count.workflows,
      tasks: t.tasks.map((x) => ({
        key: x.id, title: x.title, description: x.description, ownerRole: x.ownerRole, dueOffsetDays: x.dueOffsetDays, priority: x.priority,
        isCritical: x.isCritical, requiresEvidence: x.requiresEvidence, requiresApproval: x.requiresApproval, gate: x.gate, dependsOn: x.dependencies.map((d) => d.dependsOnTaskId),
      })),
    };
  });

  app.post('/templates', manage, async (req, reply) => {
    const { tasks, ...data } = templateInput.parse(req.body);
    validateGraph(tasks);
    const created = await db.$transaction(async (tx) => {
      const t = await tx.workflowTemplate.create({ data: { ...data, organizationId: req.user.organizationId } });
      await saveTasks(tx, t.id, tasks);
      await audit(req.user, { action: 'template.created', entityType: 'WorkflowTemplate', entityId: t.id, summary: `${req.user.name} created the workflow template “${t.name}”` }, tx);
      return t;
    });
    return reply.status(201).send({ id: created.id });
  });

  // Editing a template never changes workflows already generated from it.
  app.put('/templates/:id', manage, async (req) => {
    const { id } = idParam.parse(req.params);
    const { tasks, ...data } = templateInput.parse(req.body);
    validateGraph(tasks);
    if (!(await db.workflowTemplate.findFirst({ where: { id, organizationId: req.user.organizationId }, select: { id: true } }))) throw notFound('Template');
    await db.$transaction(async (tx) => {
      await tx.workflowTemplate.update({ where: { id }, data });
      await saveTasks(tx, id, tasks);
      await audit(req.user, { action: 'template.updated', entityType: 'WorkflowTemplate', entityId: id, summary: `${req.user.name} updated the workflow template “${data.name}”` }, tx);
    });
    return { id };
  });

  app.delete('/templates/:id', manage, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const t = await db.workflowTemplate.findFirst({ where: { id, organizationId: req.user.organizationId }, select: { name: true } });
    if (!t) throw notFound('Template');
    await db.$transaction(async (tx) => {
      await tx.workflowTemplate.delete({ where: { id } }); // existing workflows keep their tasks; only the link is cleared
      await audit(req.user, { action: 'template.deleted', entityType: 'WorkflowTemplate', entityId: id, summary: `${req.user.name} deleted the workflow template “${t.name}”` }, tx);
    });
    return reply.status(204).send();
  });
}
