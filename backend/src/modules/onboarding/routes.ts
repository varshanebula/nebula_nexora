import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { daysBetween } from '../../shared/dates.js';
import { db } from '../../shared/db.js';
import { AppError, conflict, notFound } from '../../shared/errors.js';
import { canManageEmployee, employeeScope } from '../../shared/scope.js';
import { employeeInput } from '../employees/schemas.js';
import { nextEmployeeCode, uniqueToFieldError, validateReferences } from '../employees/service.js';
import { readinessForCase, readinessInclude } from '../readiness/service.js';
import { evaluateGate, GATE_LABEL } from '../workflow/gates.js';
import { instantiateWorkflow, resolveOwners } from '../workflow/generate.js';

const requirement = z.object({ kind: z.enum(['ACCESS', 'EQUIPMENT', 'TRAINING']), name: z.string().trim().min(2).max(80) });

const createInput = z.object({
  /** Either an existing pre-joining employee, or the details of a new one. */
  employeeId: z.string().optional(),
  newEmployee: employeeInput.omit({ status: true }).optional(),
  templateId: z.string().min(1, 'Choose a workflow template.'),
  notes: z.string().trim().max(2000).nullish().transform((v) => v || null),
  requirements: z.array(requirement).max(40).default([]),
});

const fieldError = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });

/** Default portal content, used until the organisation writes its own (Settings). */
const DEFAULT_PORTAL = { intro: '', welcomeGuide: [] as string[], policies: [] as { title: string; summary: string }[], faqs: [] as { question: string; answer: string }[] };

export async function onboardingRoutes(app: FastifyInstance) {
  /**
   * Creates the onboarding case as a DRAFT with a workflow generated from the
   * template. HR then reviews and edits tasks before activating.
   */
  app.post('/onboarding', { preHandler: requirePermission('transitions:create') }, async (req, reply) => {
    const input = createInput.parse(req.body);
    const user = req.user;
    const org = { organizationId: user.organizationId };
    if (!input.employeeId === !input.newEmployee) throw fieldError('employeeId', 'Choose an employee or enter a new one.');

    const template = await db.workflowTemplate.findFirst({ where: { ...org, id: input.templateId, transitionType: 'ONBOARDING', isActive: true }, select: { id: true } });
    if (!template) throw fieldError('templateId', 'Choose an active onboarding template.');

    if (input.newEmployee) {
      // Creating employee records is its own capability.
      await requirePermission('employees:create')(req);
      await validateReferences(user, { ...input.newEmployee, status: 'PRE_JOINING' });
    } else {
      const existing = await db.employee.findFirst({ where: { AND: [await employeeScope(user), { id: input.employeeId }] }, select: { id: true, status: true } });
      if (!existing || !(await canManageEmployee(user, existing.id))) throw notFound('Employee');
      if (existing.status !== 'PRE_JOINING') throw fieldError('employeeId', 'Onboarding is for people who have not joined yet.');
      const open = await db.transitionCase.findFirst({ where: { employeeId: existing.id, type: 'ONBOARDING', status: { in: ['DRAFT', 'PENDING_APPROVAL', 'ACTIVE'] } }, select: { id: true } });
      if (open) throw conflict('This employee already has an onboarding in progress.');
    }
    const code = input.newEmployee ? input.newEmployee.employeeCode || (await nextEmployeeCode(user.organizationId)) : null;
    const requirements = [...new Map(input.requirements.map((r) => [`${r.kind}:${r.name.toLowerCase()}`, r])).values()];

    try {
      const created = await db.$transaction(async (tx) => {
        const employee = input.newEmployee
          ? await tx.employee.create({ data: { ...input.newEmployee, employeeCode: code!, status: 'PRE_JOINING', ...org } })
          : await tx.employee.findUniqueOrThrow({ where: { id: input.employeeId } });
        if (input.newEmployee) {
          await audit(user, { action: 'employee.created', entityType: 'Employee', entityId: employee.id, employeeId: employee.id, summary: `${user.name} added ${employee.fullName} to the directory` }, tx);
        }
        const c = await tx.transitionCase.create({
          data: { ...org, type: 'ONBOARDING', status: 'DRAFT', employeeId: employee.id, targetDate: employee.joiningDate, notes: input.notes, createdById: user.id, requirements: { create: requirements } },
        });
        const owners = await resolveOwners(tx, { ...org, employeeId: employee.id, managerEmployeeId: employee.managerId, preferredHrUserId: user.systemRole === 'HR' ? user.id : null });
        await instantiateWorkflow(tx, { transitionCaseId: c.id, templateId: template.id, targetDate: employee.joiningDate, owners });
        await audit(user, { action: 'transition.created', entityType: 'TransitionCase', entityId: c.id, employeeId: employee.id, transitionCaseId: c.id, summary: `${user.name} drafted onboarding for ${employee.fullName}` }, tx);
        return c;
      });
      return reply.status(201).send({ id: created.id });
    } catch (err) {
      throw uniqueToFieldError(err);
    }
  });

  /** The signed-in employee's own onboarding. Only ever returns their own data. */
  app.get('/portal', async (req) => {
    const user = req.user;
    if (!user.employeeId) return { onboarding: null };
    const c = await db.transitionCase.findFirst({
      where: { employeeId: user.employeeId, type: 'ONBOARDING', status: { in: ['ACTIVE', 'COMPLETED'] } },
      orderBy: { createdAt: 'desc' },
      include: {
        employee: { select: { fullName: true, jobTitle: true, location: true, workMode: true, department: { select: { name: true } }, manager: { select: { fullName: true, jobTitle: true, email: true, avatarUrl: true } } } },
        mentor: { select: { fullName: true, jobTitle: true, email: true, avatarUrl: true } },
        requirements: { where: { kind: { in: ['EQUIPMENT', 'TRAINING'] } }, select: { kind: true, name: true }, orderBy: { name: 'asc' } },
        documents: { where: { uploadedById: user.id }, select: { id: true, name: true, sizeBytes: true, createdAt: true }, orderBy: { createdAt: 'desc' } },
        workflow: { include: readinessInclude },
      },
    });
    if (!c) return { onboarding: null };

    const [org, setting, myTasks] = await Promise.all([
      db.organization.findUniqueOrThrow({ where: { id: user.organizationId }, select: { name: true } }),
      db.organizationSetting.findUnique({ where: { organizationId_key: { organizationId: user.organizationId, key: 'portal.content' } } }),
      db.workflowTask.findMany({
        where: { workflow: { transitionCaseId: c.id }, assigneeId: user.id },
        include: { dependencies: { include: { dependsOn: { select: { title: true, status: true } } } }, documents: { select: { id: true, name: true, sizeBytes: true, createdAt: true }, orderBy: { createdAt: 'desc' } } },
        orderBy: [{ dueDate: 'asc' }, { sortOrder: 'asc' }],
      }),
    ]);
    const all = (c.workflow?.tasks ?? []).filter((t) => t.status !== 'SKIPPED');
    // Conditions attached to their tasks, so the portal can say what is still needed.
    const gateKinds = [...new Set(myTasks.map((t) => t.gate).filter((g) => g !== 'NONE'))];
    const gates = new Map(await Promise.all(gateKinds.map(async (g) => [g, await evaluateGate(db, g, c)] as const)));
    const readiness = readinessForCase(c.workflow, c.targetDate);

    return {
      organizationName: org.name,
      content: { ...DEFAULT_PORTAL, ...((setting?.value as object | null) ?? {}) },
      onboarding: {
        id: c.id, status: c.status, joiningDate: c.targetDate, daysToJoining: daysBetween(new Date(), c.targetDate),
        employee: { ...c.employee, department: c.employee.department?.name ?? null },
        mentor: c.mentor,
        firstDayPlan: (c.firstDayPlan as { time: string; title: string }[] | null) ?? [],
        requirements: c.requirements,
        // The employee sees how preparation is going, not the internal detail of other teams' tasks.
        preparation: { total: all.length, completed: all.filter((t) => t.status === 'COMPLETED').length, ready: readiness.status === 'READY' },
        tasks: myTasks.map((t) => ({
          id: t.id, title: t.title, description: t.description, dueDate: t.dueDate, status: t.status, isCritical: t.isCritical, requiresEvidence: t.requiresEvidence, requiresApproval: t.requiresApproval,
          approvalStatus: t.approvalStatus, blockedReason: t.blockedReason,
          gate: t.gate === 'NONE' ? null : { kind: t.gate, label: GATE_LABEL[t.gate], ...(gates.get(t.gate) ?? { ok: true, message: '' }) },
          waitingOn: t.dependencies.filter((d) => d.dependsOn.status !== 'COMPLETED' && d.dependsOn.status !== 'SKIPPED').map((d) => d.dependsOn.title),
          documents: t.documents.map((d) => ({ ...d, canDelete: t.status !== "COMPLETED" })),
          canAct: c.status === 'ACTIVE',
        })),
        documents: c.documents,
      },
    };
  });
}
