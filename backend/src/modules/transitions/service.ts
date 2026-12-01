import type { Prisma, TransitionCase, TransitionType } from '@prisma/client';
import type { AuthUser } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { daysBetween } from '../../shared/dates.js';
import { db } from '../../shared/db.js';
import { badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { canManageEmployee, caseScope } from '../../shared/scope.js';
import { accessAndAssets } from '../access/routes.js';
import { caseLink, notify } from '../notifications/service.js';
import { readinessForCase, readinessInclude } from '../readiness/service.js';
import { caseResponsibilities } from '../responsibilities/service.js';
import { evaluateGate, GATE_LABEL } from '../workflow/gates.js';
import { purgeDetails } from '../details/service.js';
import { storage } from '../../shared/storage.js';
import { previewOffboarding, releaseCase } from './impact.js';

type Tx = Prisma.TransactionClient;

export const TYPE_LABEL: Record<TransitionType, string> = {
  ONBOARDING: 'onboarding',
  INTERNAL: 'internal transition',
  OFFBOARDING: 'offboarding',
};

const personSelect = { select: { id: true, fullName: true, jobTitle: true, avatarUrl: true, email: true } } satisfies Prisma.EmployeeDefaultArgs;

const detailInclude = {
  employee: { select: { ...personSelect.select, status: true, location: true, workMode: true, department: { select: { name: true } }, role: { select: { title: true } }, manager: personSelect, user: { select: { id: true } } } },
  mentor: personSelect,
  requirements: { select: { kind: true, name: true }, orderBy: { name: 'asc' } },
  createdBy: { select: { id: true, name: true } },
  approvedBy: { select: { name: true } },
  fromDepartment: { select: { name: true } },
  toDepartment: { select: { name: true } },
  fromRole: { select: { title: true } },
  toRole: { select: { title: true } },
  fromManager: { select: { fullName: true } },
  toManager: { select: { fullName: true } },
  documents: { where: { taskId: null }, select: { id: true, name: true, sizeBytes: true, createdAt: true, uploadedBy: { select: { name: true } } }, orderBy: { createdAt: 'desc' } },
  workflow: {
    include: {
      template: { select: { name: true } },
      tasks: {
        include: {
          assignee: { select: { id: true, name: true } },
          completedBy: { select: { name: true } },
          dependencies: { select: { dependsOnTaskId: true } },
          documents: { select: { id: true, name: true, sizeBytes: true, createdAt: true, uploadedById: true, uploadedBy: { select: { name: true } } }, orderBy: { createdAt: 'desc' } },
        },
        orderBy: [{ dueDate: 'asc' }, { sortOrder: 'asc' }],
      },
    },
  },
} satisfies Prisma.TransitionCaseInclude;

/** A user manages a case if they may create transitions and the employee is in their reporting line (or they have org-wide access). */
export async function canManageCase(user: AuthUser, c: { employeeId: string }): Promise<boolean> {
  return can(user.systemRole, 'transitions:create') && (await canManageEmployee(user, c.employeeId));
}

/** Loads a case the user may see, or 404. */
export async function findCase(user: AuthUser, id: string) {
  const found = await db.transitionCase.findFirst({ where: { AND: [await caseScope(user), { id }] } });
  if (!found) throw notFound('Transition');
  return found;
}

export async function requireManagedCase(user: AuthUser, id: string) {
  const found = await findCase(user, id);
  if (!(await canManageCase(user, found))) throw forbidden();
  return found;
}

// ── List ──

export async function listCases(
  user: AuthUser,
  q: { type?: TransitionType; status: 'open' | 'DRAFT' | 'PENDING_APPROVAL' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED' | 'all'; q?: string; page: number; pageSize: number },
) {
  const statusFilter: Prisma.TransitionCaseWhereInput =
    q.status === 'all' ? {} : q.status === 'open' ? { status: { in: ['DRAFT', 'PENDING_APPROVAL', 'ACTIVE'] } } : { status: q.status };
  const where: Prisma.TransitionCaseWhereInput = {
    AND: [
      await caseScope(user),
      q.type ? { type: q.type } : {},
      statusFilter,
      q.q ? { employee: { fullName: { contains: q.q, mode: 'insensitive' } } } : {},
    ],
  };
  const [rows, total, counts] = await Promise.all([
    db.transitionCase.findMany({
      where,
      include: {
        employee: { select: { id: true, fullName: true, jobTitle: true, avatarUrl: true, department: { select: { name: true } } } },
        workflow: { include: readinessInclude },
      },
      orderBy: [{ targetDate: q.status === 'COMPLETED' || q.status === 'CANCELLED' ? 'desc' : 'asc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
    db.transitionCase.count({ where }),
    db.transitionCase.groupBy({ by: ['status'], where: { AND: [await caseScope(user), q.type ? { type: q.type } : {}] }, _count: true }),
  ]);
  return {
    items: rows.map((c) => {
      const r = c.status === 'ACTIVE' ? readinessForCase(c.workflow, c.targetDate) : null;
      const tasks = c.workflow?.tasks.filter((t) => t.status !== 'SKIPPED') ?? [];
      return {
        id: c.id, type: c.type, status: c.status, internalKind: c.internalKind, targetDate: c.targetDate, isDemo: c.isDemo,
        employee: { ...c.employee, department: c.employee.department?.name ?? null },
        totalTasks: tasks.length,
        completedTasks: tasks.filter((t) => t.status === 'COMPLETED').length,
        readiness: r && { score: r.score, status: r.status, blockers: r.blockers.length, risks: r.risks.length, topIssue: (r.blockers[0] ?? r.risks.find((x) => x.severity === 'high'))?.reason ?? null },
      };
    }),
    total, page: q.page, pageSize: q.pageSize,
    counts: Object.fromEntries(counts.map((c) => [c.status, c._count])) as Record<string, number>,
  };
}

// ── Detail ──

export async function getCaseDetail(user: AuthUser, id: string) {
  const c = await db.transitionCase.findFirst({ where: { AND: [await caseScope(user), { id }] }, include: detailInclude });
  if (!c) throw notFound('Transition');

  const manage = await canManageCase(user, c);
  const own = c.employeeId === user.employeeId;
  const readiness = readinessForCase(c.workflow, c.targetDate);
  const tasks = c.workflow?.tasks ?? [];
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const active = c.status === 'ACTIVE';
  const activity = await db.activityLog.findMany({
    where: { organizationId: user.organizationId, transitionCaseId: id, NOT: { action: { in: ['document.downloaded', 'document.viewed', 'detail.viewed'] } } },
    select: { id: true, summary: true, createdAt: true, metadata: true, action: true },
    orderBy: { createdAt: 'desc' },
    take: 40,
  });
  const openTasks = tasks.filter((t) => t.status !== 'COMPLETED' && t.status !== 'SKIPPED');

  // Gates: evaluated once per kind, then attached to the tasks that carry them.
  const gateKinds = [...new Set(tasks.map((t) => t.gate).filter((g) => g !== 'NONE'))];
  const gates = new Map(await Promise.all(gateKinds.map(async (g) => [g, await evaluateGate(db, g, c)] as const)));

  // Moves and departures carry the things being moved: responsibilities, access, assets.
  const moving = c.type !== 'ONBOARDING';
  const [responsibilities, accessAssets, departure] = await Promise.all([
    moving ? caseResponsibilities(user, c.id) : [],
    moving ? accessAndAssets(user, c.employeeId, c.id) : null,
    // The wider impact picture is for the people managing the departure.
    c.type === 'OFFBOARDING' && manage && c.status !== 'COMPLETED' && c.status !== 'CANCELLED' ? previewOffboarding(user, c.employeeId) : null,
  ]);
  const underReview = accessAssets?.grants.filter((g) => g.transitionCaseId === c.id) ?? [];
  const move =
    c.type === 'INTERNAL'
      ? ([
          ['Job title', c.fromJobTitle, c.toJobTitle],
          ['Department', c.fromDepartment?.name, c.toDepartment?.name],
          ['Role', c.fromRole?.title, c.toRole?.title],
          ['Manager', c.fromManager?.fullName, c.toManager?.fullName],
          ['Location', c.fromLocation, c.toLocation],
          ['Work arrangement', c.fromWorkMode, c.toWorkMode],
        ] as const).map(([field, from, to]) => ({ field, from: from ?? null, to: to ?? null, changed: (from ?? null) !== (to ?? null) }))
      : null;

  return {
    id: c.id, type: c.type, status: c.status, internalKind: c.internalKind, departureType: c.departureType,
    targetDate: c.targetDate, notes: c.notes, isDemo: c.isDemo, createdAt: c.createdAt, approvedAt: c.approvedAt, completedAt: c.completedAt,
    createdBy: c.createdBy?.name ?? null, approvedBy: c.approvedBy?.name ?? null,
    templateName: c.workflow?.template?.name ?? null,
    employee: { ...c.employee, user: undefined, hasLogin: !!c.employee.user, department: c.employee.department?.name ?? null, role: c.employee.role?.title ?? null },
    mentor: c.mentor,
    firstDayPlan: (c.firstDayPlan as { time: string; title: string }[] | null) ?? [],
    requirements: c.requirements,
    // Readiness only means something once the workflow is running.
    readiness: active ? readiness : null,
    tasks: tasks.map((t) => {
      const deps = t.dependencies.map((d) => byId.get(d.dependsOnTaskId)).filter((d) => !!d);
      const waitingOn = deps.filter((d) => d.status !== 'COMPLETED' && d.status !== 'SKIPPED');
      const mine = t.assigneeId === user.id;
      return {
        id: t.id, title: t.title, description: t.description, ownerRole: t.ownerRole, assignee: t.assignee, dueDate: t.dueDate,
        priority: t.priority, status: t.status, isCritical: t.isCritical, requiresEvidence: t.requiresEvidence,
        requiresApproval: t.requiresApproval, approvalStatus: t.approvalStatus, blockedReason: t.blockedReason,
        gate: t.gate === 'NONE' ? null : { kind: t.gate, label: GATE_LABEL[t.gate], ...(gates.get(t.gate) ?? { ok: true, message: '' }) },
        completedAt: t.completedAt, completedBy: t.completedBy?.name ?? null,
        dependsOn: deps.map((d) => ({ id: d.id, title: d.title, status: d.status })),
        waitingOn: waitingOn.map((d) => d.title),
        documents: t.documents.map(({ uploadedById, ...d }) => ({ ...d, canDelete: (manage || uploadedById === user.id) && t.status !== 'COMPLETED' })),
        // What this user may do with the task right now.
        canAct: active && (mine || manage),
        canApprove: active && manage && t.approvalStatus === 'PENDING' && t.completedById !== user.id,
        canEdit: manage && c.status !== 'COMPLETED' && c.status !== 'CANCELLED',
      };
    }),
    documents: c.documents,
    move,
    responsibilities,
    access: accessAssets && { grants: underReview, otherActive: accessAssets.grants.filter((g) => g.transitionCaseId !== c.id && g.status === 'ACTIVE').length, canAddGrant: accessAssets.canAddGrant },
    assets: accessAssets && { items: accessAssets.assets, canAddAsset: accessAssets.canAddAsset },
    impact: moving
      ? {
          responsibilities: responsibilities.length,
          withoutPlan: responsibilities.filter((r) => r.transferPlan === 'UNDECIDED').length,
          notValidated: responsibilities.filter((r) => r.validationStatus !== 'VALIDATED').length,
          criticalOpen: responsibilities.filter((r) => (r.priority === 'CRITICAL' || r.priority === 'HIGH') && r.validationStatus !== 'VALIDATED').length,
          needsDocumentation: responsibilities.filter((r) => r.needsDocumentation && r.knowledgeItems === 0).length,
          accessUndecided: underReview.filter((g) => !g.decision).length,
          accessUnconfirmed: underReview.filter((g) => g.decision && g.decision !== 'RETAIN' && !g.confirmedAt).length,
          assetsOutstanding: accessAssets?.assets.filter((a) => a.status === 'ASSIGNED').length ?? 0,
          departure: departure && {
            projects: departure.projects, pendingWork: departure.pendingWork, knowledge: departure.knowledge, customerRelationships: departure.customerRelationships,
            directReports: departure.directReports, inheriting: departure.inheriting, notTracked: departure.notTracked,
          },
        }
      : null,
    activity: activity.map((a) => ({ id: a.id, summary: a.summary, createdAt: a.createdAt, note: (a.metadata as { reason?: string } | null)?.reason ?? null })),
    permissions: {
      manage,
      edit: manage && (c.status === 'DRAFT' || c.status === 'PENDING_APPROVAL' || c.status === 'ACTIVE'),
      submit: manage && c.status === 'DRAFT',
      // Activating is an approval, and nobody approves their own transition.
      activate: manage && !own && can(user.systemRole, 'transitions:approve') && (c.type !== 'OFFBOARDING' || can(user.systemRole, 'transitions:view_all')) && (c.status === 'DRAFT' || c.status === 'PENDING_APPROVAL'),
      complete: manage && active,
      cancel: manage && (c.status === 'DRAFT' || c.status === 'PENDING_APPROVAL' || active),
    },
    completion: active
      ? {
          ready: readiness.status === 'READY',
          dateReached: daysBetween(new Date(), c.targetDate) <= 0,
          openOptionalTasks: openTasks.filter((t) => !t.isCritical).length,
        }
      : null,
  };
}

// ── Lifecycle ──

async function taskAssignees(tx: Tx, caseId: string): Promise<string[]> {
  const rows = await tx.workflowTask.findMany({ where: { workflow: { transitionCaseId: caseId }, assigneeId: { not: null } }, select: { assigneeId: true }, distinct: ['assigneeId'] });
  return rows.map((r) => r.assigneeId!);
}

/** DRAFT → PENDING_APPROVAL. */
export async function submitCase(user: AuthUser, id: string) {
  const c = await requireManagedCase(user, id);
  const employee = await db.employee.findUniqueOrThrow({ where: { id: c.employeeId }, select: { fullName: true } });
  await db.$transaction(async (tx) => {
    await requireTasks(tx, c.id);
    const { count } = await tx.transitionCase.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'PENDING_APPROVAL' } });
    if (count === 0) throw conflict('Only a draft can be submitted for approval.');
    await audit(user, { action: 'transition.submitted', entityType: 'TransitionCase', entityId: id, employeeId: c.employeeId, transitionCaseId: id, summary: `${user.name} submitted the ${TYPE_LABEL[c.type]} for ${employee.fullName} for approval` }, tx);
    const approvers = await tx.user.findMany({ where: { organizationId: c.organizationId, isActive: true, systemRole: { in: ['ADMIN', 'HR'] }, id: { not: user.id } }, select: { id: true } });
    await notify(c.organizationId, approvers.map((a) => ({ userId: a.id, type: 'APPROVAL_REQUIRED' as const, title: `Approval needed: ${TYPE_LABEL[c.type]} for ${employee.fullName}`, body: `Submitted by ${user.name}.`, link: caseLink(c.type, id) })), tx);
  });
  return { ok: true, status: 'PENDING_APPROVAL' };
}

async function requireTasks(tx: Tx, caseId: string) {
  const n = await tx.workflowTask.count({ where: { workflow: { transitionCaseId: caseId } } });
  if (n === 0) throw badRequest('Add at least one task before continuing.');
}

/** DRAFT or PENDING_APPROVAL → ACTIVE. Starts the workflow and tells task owners. */
export async function activateCase(user: AuthUser, id: string, from: ('DRAFT' | 'PENDING_APPROVAL')[]) {
  const c = await requireManagedCase(user, id);
  if (!can(user.systemRole, 'transitions:approve')) throw forbidden();
  if (c.employeeId === user.employeeId) throw forbidden('You cannot approve your own transition.');
  // A departure ends someone's employment and access, so a manager proposes it and People Operations approve it.
  if (c.type === 'OFFBOARDING' && !can(user.systemRole, 'transitions:view_all')) throw forbidden('A departure is approved by People Operations. Submit it for approval.');
  const employee = await db.employee.findUniqueOrThrow({ where: { id: c.employeeId }, select: { fullName: true } });
  const label = TYPE_LABEL[c.type];

  await db.$transaction(async (tx) => {
    await requireTasks(tx, id);
    // Status is re-checked in the write so two concurrent decisions cannot both win.
    const { count } = await tx.transitionCase.updateMany({ where: { id, status: { in: from } }, data: { status: 'ACTIVE', approvedById: user.id, approvedAt: new Date() } });
    if (count === 0) throw conflict(from.length === 1 ? 'This transition is not awaiting approval.' : 'This transition has already been activated or closed.');
    await tx.workflow.updateMany({ where: { transitionCaseId: id }, data: { status: 'ACTIVE', activatedAt: new Date() } });
    if (c.type === 'OFFBOARDING') {
      // The departure is now official: the profile shows the notice period.
      await tx.employee.update({ where: { id: c.employeeId }, data: { status: 'ON_NOTICE', lastWorkingDay: c.targetDate } });
    }
    await audit(user, { action: 'transition.approved', entityType: 'TransitionCase', entityId: id, employeeId: c.employeeId, transitionCaseId: id, summary: `${user.name} ${c.status === 'DRAFT' ? 'activated' : 'approved'} the ${label} for ${employee.fullName}` }, tx);
    const assignees = (await taskAssignees(tx, id)).filter((a) => a !== user.id);
    await notify(c.organizationId, assignees.map((userId) => ({ userId, type: 'TASK_ASSIGNED' as const, title: `New tasks: ${label} for ${employee.fullName}`, body: 'The workflow is active and your tasks are ready.', link: caseLink(c.type, id) })), tx);
  });
  return { ok: true, status: 'ACTIVE' };
}

/** PENDING_APPROVAL → DRAFT with a reason. */
export async function rejectCase(user: AuthUser, id: string, reason: string) {
  const c = await requireManagedCase(user, id);
  if (!can(user.systemRole, 'transitions:approve')) throw forbidden();
  if (c.employeeId === user.employeeId) throw forbidden('You cannot decide on your own transition.');
  const employee = await db.employee.findUniqueOrThrow({ where: { id: c.employeeId }, select: { fullName: true } });
  await db.$transaction(async (tx) => {
    const { count } = await tx.transitionCase.updateMany({ where: { id, status: 'PENDING_APPROVAL' }, data: { status: 'DRAFT' } });
    if (count === 0) throw conflict('This transition is not awaiting approval.');
    await audit(user, { action: 'transition.rejected', entityType: 'TransitionCase', entityId: id, employeeId: c.employeeId, transitionCaseId: id, summary: `${user.name} sent back the ${TYPE_LABEL[c.type]} for ${employee.fullName}`, metadata: { reason } }, tx);
    await notify(c.organizationId, [c.createdById && c.createdById !== user.id ? { userId: c.createdById, type: 'APPROVAL_REQUIRED' as const, title: `Sent back: ${TYPE_LABEL[c.type]} for ${employee.fullName}`, body: reason, link: caseLink(c.type, id) } : null], tx);
  });
  return { ok: true, status: 'DRAFT' };
}

/**
 * ACTIVE → COMPLETED. Requires readiness READY and the target date reached.
 * Optional tasks still open are closed as skipped, and that is recorded.
 */
export async function completeCase(user: AuthUser, id: string) {
  const c = await requireManagedCase(user, id);
  if (c.status !== 'ACTIVE') throw conflict('Only an active transition can be completed.');
  const full = await db.transitionCase.findUniqueOrThrow({ where: { id }, include: { workflow: { include: readinessInclude }, employee: { select: { fullName: true, status: true } } } });
  const readiness = readinessForCase(full.workflow, full.targetDate);
  if (readiness.status !== 'READY') throw conflict(`This ${TYPE_LABEL[c.type]} is not ready: ${readiness.criticalTotal - readiness.criticalCompleted} critical task(s) open, ${readiness.blockers.length} blocker(s).`);
  if (daysBetween(new Date(), c.targetDate) > 0) throw conflict('This cannot be completed before the target date.');
  if (c.type !== 'ONBOARDING') {
    // Independent of how the workflow was built: nothing may be left dangling when someone moves or leaves.
    const [undecided, unconfirmed, unvalidated] = await Promise.all([
      db.accessGrant.count({ where: { transitionCaseId: id, decision: null } }),
      db.accessGrant.count({ where: { transitionCaseId: id, decision: { in: ['REVOKE', 'GRANT', 'DENY'] }, confirmedAt: null } }),
      db.responsibility.count({ where: { transitionCaseId: id, validationStatus: { not: 'VALIDATED' } } }),
    ]);
    if (undecided || unconfirmed) throw conflict(`Access is not settled: ${undecided} entr${undecided === 1 ? 'y' : 'ies'} undecided, ${unconfirmed} change${unconfirmed === 1 ? '' : 's'} not confirmed.`);
    if (unvalidated) throw conflict(`${unvalidated} responsibilit${unvalidated === 1 ? 'y has' : 'ies have'} not been handed over and validated.`);
    if (c.type === 'OFFBOARDING') {
      const [assets, stillOwned] = await Promise.all([
        db.asset.count({ where: { employeeId: c.employeeId, status: 'ASSIGNED' } }),
        db.responsibility.count({ where: { ownerId: c.employeeId } }),
      ]);
      if (assets) throw conflict(`${assets} asset${assets === 1 ? ' has' : 's have'} not been returned or written off.`);
      if (stillOwned) throw conflict(`${stillOwned} responsibilit${stillOwned === 1 ? 'y is' : 'ies are'} still owned by this employee.`);
    }
  }

  await db.$transaction(async (tx) => {
    const { count } = await tx.transitionCase.updateMany({ where: { id, status: 'ACTIVE' }, data: { status: 'COMPLETED', completedAt: new Date() } });
    if (count === 0) throw conflict('Only an active transition can be completed.');
    const skipped = await tx.workflowTask.updateMany({ where: { workflow: { transitionCaseId: id }, status: { in: ['PENDING', 'IN_PROGRESS'] } }, data: { status: 'SKIPPED' } });
    await tx.workflow.updateMany({ where: { transitionCaseId: id }, data: { status: 'COMPLETED' } });
    if (c.type === 'ONBOARDING' && full.employee.status === 'PRE_JOINING') {
      await tx.employee.update({ where: { id: c.employeeId }, data: { status: 'ACTIVE' } });
    }
    if (c.type === 'INTERNAL') {
      // Only now, approved and complete, does the profile take the new state.
      await tx.employee.update({
        where: { id: c.employeeId },
        data: { jobTitle: c.toJobTitle ?? undefined, departmentId: c.toDepartmentId, roleId: c.toRoleId, managerId: c.toManagerId, location: c.toLocation ?? undefined, workMode: c.toWorkMode ?? undefined },
      });
    }
    if (c.type === 'OFFBOARDING') {
      await tx.employee.update({ where: { id: c.employeeId }, data: { status: 'DEPARTED', lastWorkingDay: c.targetDate } });
      // A departed employee can no longer sign in.
      await tx.user.updateMany({ where: { employeeId: c.employeeId }, data: { isActive: false } });
      await tx.session.deleteMany({ where: { user: { employeeId: c.employeeId } } });
    }
    await audit(user, { action: 'transition.completed', entityType: 'TransitionCase', entityId: id, employeeId: c.employeeId, transitionCaseId: id, summary: `${user.name} completed the ${TYPE_LABEL[c.type]} for ${full.employee.fullName}`, metadata: { optionalTasksSkipped: skipped.count } }, tx);
  });
  if (c.type === 'INTERNAL') await suggestLoginRoles(user.organizationId, [c.employeeId, c.toManagerId]);
  return { ok: true, status: 'COMPLETED' };
}

/**
 * After a move, someone may lead people while their login is still an employee's. NEXORA never
 * changes a login role by itself: it tells the administrators, who decide under Settings.
 */
async function suggestLoginRoles(organizationId: string, employeeIds: (string | null)[]) {
  const ids = employeeIds.filter((x): x is string => !!x);
  const users = await db.user.findMany({ where: { organizationId, isActive: true, systemRole: 'EMPLOYEE', employeeId: { in: ids } }, select: { name: true, employeeId: true } });
  const leading = [];
  for (const u of users) if (await db.employee.count({ where: { managerId: u.employeeId!, status: { not: 'DEPARTED' } } })) leading.push(u);
  if (!leading.length) return;
  const admins = await db.user.findMany({ where: { organizationId, isActive: true, systemRole: 'ADMIN' }, select: { id: true } });
  await notify(organizationId, leading.flatMap((u) => admins.map((a) => ({ userId: a.id, type: 'APPROVAL_REQUIRED' as const, title: `${u.name} now has people reporting to them`, body: 'Their login is still an employee login, so they cannot see or manage their team. Review their role under Settings, Users and roles.', link: '/settings?tab=users', dedupeKey: `rolesuggest:${u.employeeId}:${a.id}` }))));
}

export async function cancelCase(user: AuthUser, id: string, reason: string) {
  const c = await requireManagedCase(user, id);
  const employee = await db.employee.findUniqueOrThrow({ where: { id: c.employeeId }, select: { fullName: true } });
  const purged = await db.$transaction(async (tx) => {
    const { count } = await tx.transitionCase.updateMany({ where: { id, status: { in: ['DRAFT', 'PENDING_APPROVAL', 'ACTIVE'] } }, data: { status: 'CANCELLED' } });
    if (count === 0) throw conflict('This transition is already closed.');
    await releaseCase(tx, c);
    // Someone who never joined: their identity and bank details are not kept.
    let keys: string[] = [];
    if (c.type === 'ONBOARDING' && (await tx.employee.findUnique({ where: { id: c.employeeId }, select: { status: true } }))?.status === 'PRE_JOINING') {
      keys = await purgeDetails(tx, c.employeeId);
      if (keys.length) await audit(user, { action: 'detail.purged', entityType: 'Employee', entityId: c.employeeId, employeeId: c.employeeId, transitionCaseId: id, summary: `Personal details and proof documents for ${employee.fullName} were deleted because their onboarding was cancelled` }, tx);
    }
    await audit(user, { action: 'transition.cancelled', entityType: 'TransitionCase', entityId: id, employeeId: c.employeeId, transitionCaseId: id, summary: `${user.name} cancelled the ${TYPE_LABEL[c.type]} for ${employee.fullName}`, metadata: { reason } }, tx);
    return keys;
  });
  await Promise.all(purged.map((key) => storage.remove(key)));
  return { ok: true, status: 'CANCELLED' };
}

/** Mentor, first-day plan and notes. */
export async function updateCaseDetails(
  user: AuthUser,
  id: string,
  input: { mentorId?: string | null; firstDayPlan?: { time: string; title: string }[]; notes?: string | null },
) {
  const c = await requireManagedCase(user, id);
  if (c.status === 'COMPLETED' || c.status === 'CANCELLED') throw conflict('A closed transition cannot be changed.');
  if (input.mentorId) {
    if (input.mentorId === c.employeeId) throw badRequest('An employee cannot be their own mentor.');
    const mentor = await db.employee.findFirst({ where: { id: input.mentorId, organizationId: c.organizationId, status: { in: ['ACTIVE', 'ON_NOTICE'] } }, select: { id: true } });
    if (!mentor) throw badRequest('Choose a current employee as mentor.');
  }
  const changed = Object.keys(input).filter((k) => input[k as keyof typeof input] !== undefined);
  await db.$transaction(async (tx) => {
    await tx.transitionCase.update({ where: { id }, data: { mentorId: input.mentorId, firstDayPlan: input.firstDayPlan, notes: input.notes } });
    await audit(user, { action: 'transition.updated', entityType: 'TransitionCase', entityId: id, employeeId: c.employeeId, transitionCaseId: id, summary: `${user.name} updated ${changed.map((k) => ({ mentorId: 'the mentor', firstDayPlan: 'the first-day plan', notes: 'the notes' })[k]).join(' and ')}` }, tx);
  });
  return { ok: true };
}

export type CaseRow = TransitionCase;
