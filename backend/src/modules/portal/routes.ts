import type { FastifyInstance } from 'fastify';
import { daysBetween } from '../../shared/dates.js';
import { db } from '../../shared/db.js';
import { caseResponsibilities } from '../responsibilities/service.js';
import { evaluateGate, GATE_LABEL } from '../workflow/gates.js';

/**
 * The signed-in employee's own move or departure, in their terms: what they
 * need to hand over, capture, return and do. Only ever their own, and only once
 * the transition is active — never while it is still being prepared.
 */
export async function portalRoutes(app: FastifyInstance) {
  app.get('/portal/transition', async (req) => {
    const user = req.user;
    if (!user.employeeId) return { transition: null };
    const c = await db.transitionCase.findFirst({
      where: { employeeId: user.employeeId, type: { in: ['OFFBOARDING', 'INTERNAL'] }, status: 'ACTIVE' },
      orderBy: { createdAt: 'desc' },
      include: {
        employee: { select: { fullName: true, manager: { select: { fullName: true, jobTitle: true, email: true, avatarUrl: true } } } },
        fromDepartment: { select: { name: true } }, toDepartment: { select: { name: true } },
        fromRole: { select: { title: true } }, toRole: { select: { title: true } },
        fromManager: { select: { fullName: true } }, toManager: { select: { fullName: true } },
        documents: { where: { uploadedById: user.id, taskId: null }, select: { id: true, name: true, sizeBytes: true, createdAt: true }, orderBy: { createdAt: 'desc' } },
      },
    });
    if (!c) return { transition: null };

    const [tasks, responsibilities, assets, knowledge] = await Promise.all([
      db.workflowTask.findMany({
        where: { workflow: { transitionCaseId: c.id }, assigneeId: user.id },
        include: { dependencies: { include: { dependsOn: { select: { title: true, status: true } } } }, documents: { select: { id: true, name: true, sizeBytes: true, createdAt: true }, orderBy: { createdAt: 'desc' } } },
        orderBy: [{ dueDate: 'asc' }, { sortOrder: 'asc' }],
      }),
      caseResponsibilities(user, c.id),
      db.asset.findMany({ where: { employeeId: user.employeeId }, select: { id: true, name: true, assetTag: true, category: true, status: true, returnedAt: true }, orderBy: [{ status: 'asc' }, { name: 'asc' }] }),
      db.knowledgeItem.findMany({ where: { ownerId: user.employeeId }, select: { id: true, title: true, status: true, responsibilityId: true, reviewNote: true, successor: { select: { fullName: true } } }, orderBy: { updatedAt: 'desc' } }),
    ]);
    const gateKinds = [...new Set(tasks.map((t) => t.gate).filter((g) => g !== 'NONE'))];
    const gates = new Map(await Promise.all(gateKinds.map(async (g) => [g, await evaluateGate(db, g, c)] as const)));
    const documented = new Set(knowledge.map((k) => k.responsibilityId).filter(Boolean));

    const change = (field: string, from: string | null | undefined, to: string | null | undefined) => ({ field, from: from ?? null, to: to ?? null });
    return {
      transition: {
        id: c.id, type: c.type, internalKind: c.internalKind, targetDate: c.targetDate, daysToTarget: daysBetween(new Date(), c.targetDate),
        manager: c.employee.manager,
        // What is changing, for an internal move.
        changes: c.type === 'INTERNAL'
          ? [change('Job title', c.fromJobTitle, c.toJobTitle), change('Department', c.fromDepartment?.name, c.toDepartment?.name), change('Role', c.fromRole?.title, c.toRole?.title), change('Manager', c.fromManager?.fullName, c.toManager?.fullName), change('Location', c.fromLocation, c.toLocation), change('Work arrangement', c.fromWorkMode, c.toWorkMode)].filter((x) => x.from !== x.to)
          : [],
        tasks: tasks.map((t) => ({
          id: t.id, title: t.title, description: t.description, dueDate: t.dueDate, status: t.status, isCritical: t.isCritical, requiresEvidence: t.requiresEvidence, requiresApproval: t.requiresApproval,
          approvalStatus: t.approvalStatus, blockedReason: t.blockedReason,
          gate: t.gate === 'NONE' ? null : { kind: t.gate, label: GATE_LABEL[t.gate], ...(gates.get(t.gate) ?? { ok: true, message: '' }) },
          waitingOn: t.dependencies.filter((d) => d.dependsOn.status !== 'COMPLETED' && d.dependsOn.status !== 'SKIPPED').map((d) => d.dependsOn.title),
          documents: t.documents.map((d) => ({ ...d, canDelete: t.status !== 'COMPLETED' })),
          canAct: true,
        })),
        responsibilities,
        // Responsibilities flagged as undocumented that have nothing captured yet.
        toDocument: responsibilities.filter((r) => r.needsDocumentation && !documented.has(r.id)).map((r) => ({ id: r.id, name: r.name })),
        knowledge: knowledge.map((k) => ({ id: k.id, title: k.title, status: k.status, successor: k.successor?.fullName ?? null, needsAttention: k.status === 'CAPTURED' || k.status === 'STRUCTURED', reviewNote: k.reviewNote })),
        assets,
        documents: c.documents.map((d) => ({ ...d, canDelete: true })),
      },
    };
  });
}
