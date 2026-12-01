import type { Prisma, RequirementKind } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { requirePermission } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { daysBetween } from '../../shared/dates.js';
import { db } from '../../shared/db.js';
import { AppError, conflict, notFound } from '../../shared/errors.js';
import { canManageEmployee, employeeScope } from '../../shared/scope.js';
import { linkResponsibilities } from '../responsibilities/service.js';
import { instantiateWorkflow, resolveOwners } from '../workflow/generate.js';

/**
 * Impact analysis and creation for internal moves and departures.
 * Everything here is read from records. Where something is not tracked, the
 * response says so (`notTracked`) instead of guessing.
 */

type Tx = Prisma.TransactionClient;
const OPEN = ['DRAFT', 'PENDING_APPROVAL', 'ACTIVE'] as const;
const fieldError = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date.').transform((v) => new Date(`${v}T00:00:00Z`));
const optional = z.string().nullish().transform((v) => v || undefined);

const proposedState = z.object({
  employeeId: z.string().min(1, 'Choose an employee.'),
  toJobTitle: z.string().trim().max(120).nullish().transform((v) => v || undefined),
  toDepartmentId: optional,
  toRoleId: optional,
  toManagerId: optional,
  toLocation: z.string().trim().max(80).nullish().transform((v) => v || undefined),
  // The form sends an empty string for "no change".
  toWorkMode: z.preprocess((v) => v || undefined, z.enum(['ONSITE', 'HYBRID', 'REMOTE']).optional()),
});
const internalInput = proposedState.extend({
  internalKind: z.enum(['ROLE_CHANGE', 'DEPARTMENT_CHANGE', 'TEAM_TRANSFER', 'LOCATION_CHANGE', 'PROMOTION', 'MANAGER_CHANGE', 'WORK_ARRANGEMENT_CHANGE']),
  effectiveDate: dateOnly,
  templateId: z.string().min(1, 'Choose a workflow template.'),
  notes: z.string().trim().max(2000).nullish().transform((v) => v || null),
  /** Responsibilities the employee will hand over as part of the move. */
  transferResponsibilityIds: z.array(z.string()).max(50).default([]),
});
const offboardingInput = z.object({
  employeeId: z.string().min(1, 'Choose an employee.'),
  lastWorkingDay: dateOnly,
  departureType: z.enum(['RESIGNATION', 'TERMINATION', 'RETIREMENT', 'CONTRACT_END', 'OTHER']),
  templateId: z.string().min(1, 'Choose a workflow template.'),
  notes: z.string().trim().max(2000).nullish().transform((v) => v || null),
});

const employeeState = {
  id: true, fullName: true, jobTitle: true, avatarUrl: true, status: true, location: true, workMode: true, managerId: true, departmentId: true, roleId: true, lastWorkingDay: true,
  department: { select: { id: true, name: true } },
  role: { select: { id: true, title: true } },
  manager: { select: { id: true, fullName: true } },
} satisfies Prisma.EmployeeSelect;

async function loadEmployee(user: AuthUser, id: string) {
  const e = await db.employee.findFirst({ where: { AND: [await employeeScope(user), { id }] }, select: employeeState });
  if (!e || !(await canManageEmployee(user, e.id))) throw notFound('Employee');
  return e;
}

/** Role requirements plus what everyone in the department needs. */
async function requirementsFor(roleId: string | null | undefined, departmentId: string | null | undefined) {
  const [role, dept] = await Promise.all([
    roleId ? db.roleRequirement.findMany({ where: { roleId }, select: { kind: true, name: true } }) : [],
    departmentId ? db.departmentRequirement.findMany({ where: { departmentId }, select: { kind: true, name: true } }) : [],
  ]);
  const byKind = (kind: RequirementKind) => [...new Set([...role, ...dept].filter((r) => r.kind === kind).map((r) => r.name))].sort();
  return { ACCESS: byKind('ACCESS'), EQUIPMENT: byKind('EQUIPMENT'), TRAINING: byKind('TRAINING'), departmentOnly: dept.map((d) => d.name) };
}

const responsibilitySummary = {
  id: true, name: true, priority: true, frequency: true, needsDocumentation: true, documentationUrl: true, associatedProjects: true, associatedSystems: true,
  proposedSuccessor: { select: { id: true, fullName: true } },
  _count: { select: { knowledgeItems: true } },
} satisfies Prisma.ResponsibilitySelect;

// ── Internal move ──

export async function previewInternal(user: AuthUser, input: z.infer<typeof proposedState>) {
  const e = await loadEmployee(user, input.employeeId);
  const org = { organizationId: user.organizationId };
  const [toDept, toRole, toManager] = await Promise.all([
    input.toDepartmentId ? db.department.findFirst({ where: { ...org, id: input.toDepartmentId }, select: { id: true, name: true } }) : null,
    input.toRoleId ? db.role.findFirst({ where: { ...org, id: input.toRoleId }, select: { id: true, title: true } }) : null,
    input.toManagerId ? db.employee.findFirst({ where: { ...org, id: input.toManagerId }, select: { id: true, fullName: true } }) : null,
  ]);
  if (input.toDepartmentId && !toDept) throw fieldError('toDepartmentId', 'Choose a department.');
  if (input.toRoleId && !toRole) throw fieldError('toRoleId', 'Choose a role.');
  if (input.toManagerId) {
    if (!toManager) throw fieldError('toManagerId', 'Choose a manager.');
    if (toManager.id === e.id) throw fieldError('toManagerId', 'An employee cannot be their own manager.');
    // The new manager must not report (directly or indirectly) to this employee.
    let cursor: string | null = toManager.id;
    for (let depth = 0; cursor && depth < 50; depth++) {
      const next: { managerId: string | null } | null = await db.employee.findUnique({ where: { id: cursor }, select: { managerId: true } });
      cursor = next?.managerId ?? null;
      if (cursor === e.id) throw fieldError('toManagerId', 'This person reports to the employee, so they cannot become their manager.');
    }
  }

  const proposed = {
    jobTitle: input.toJobTitle ?? e.jobTitle,
    department: toDept ?? e.department,
    role: toRole ?? e.role,
    manager: toManager ?? e.manager,
    location: input.toLocation ?? e.location,
    workMode: input.toWorkMode ?? e.workMode,
  };
  const current = { jobTitle: e.jobTitle, department: e.department, role: e.role, manager: e.manager, location: e.location, workMode: e.workMode };
  const label = (v: { name?: string; title?: string; fullName?: string } | string | null) => (v === null ? null : typeof v === 'string' ? v : (v.name ?? v.title ?? v.fullName ?? null));
  const fields = [['Job title', 'jobTitle'], ['Department', 'department'], ['Role', 'role'], ['Manager', 'manager'], ['Location', 'location'], ['Work arrangement', 'workMode']] as const;
  const changes = fields
    .map(([name, key]) => ({ field: name, from: label(current[key]), to: label(proposed[key]) }))
    .filter((c) => c.from !== c.to);

  const [before, after, grants, responsibilities] = await Promise.all([
    requirementsFor(e.roleId, e.departmentId),
    requirementsFor(proposed.role?.id, proposed.department?.id),
    db.accessGrant.findMany({ where: { employeeId: e.id, status: 'ACTIVE' }, select: { id: true, system: true, level: true }, orderBy: { system: 'asc' } }),
    db.responsibility.findMany({ where: { ownerId: e.id }, select: responsibilitySummary, orderBy: [{ priority: 'desc' }, { name: 'asc' }] }),
  ]);
  const has = new Set(grants.map((g) => g.system.toLowerCase()));
  const needed = new Set(after.ACCESS.map((a) => a.toLowerCase()));
  const hadTraining = new Set(before.TRAINING);
  const hadEquipment = new Set(before.EQUIPMENT);

  return {
    employee: { id: e.id, fullName: e.fullName, avatarUrl: e.avatarUrl, status: e.status },
    current, proposed, changes,
    access: {
      toAdd: after.ACCESS.filter((a) => !has.has(a.toLowerCase())),
      // Held today but not part of the new role or department: reviewed, never removed automatically.
      toReview: grants.filter((g) => !needed.has(g.system.toLowerCase())),
      unchanged: grants.filter((g) => needed.has(g.system.toLowerCase())).map((g) => g.system),
    },
    training: after.TRAINING.filter((t) => !hadTraining.has(t)),
    equipment: after.EQUIPMENT.filter((t) => !hadEquipment.has(t)),
    departmentRequirements: proposed.department?.id !== e.departmentId ? after.departmentOnly : [],
    responsibilities: responsibilities.map((r) => ({ id: r.id, name: r.name, priority: r.priority, frequency: r.frequency, successor: r.proposedSuccessor, needsDocumentation: r.needsDocumentation })),
    approvals: [
      'Someone with approval rights, other than the employee, must approve before anything starts.',
      'Security reviews every access change; IT applies it only after that decision.',
    ],
    notTracked: [
      ...(grants.length === 0 ? ['No access is recorded for this employee, so removals cannot be identified. Record their current access first.'] : []),
      ...(!proposed.role ? ['No role is set, so role requirements are unknown.'] : []),
    ],
  };
}

/** Puts current access under review for the case and adds proposals for access the new state needs. */
async function openAccessReview(tx: Tx, organizationId: string, caseId: string, employeeId: string, reviewIds: string[], toAdd: string[]) {
  if (reviewIds.length) {
    await tx.accessGrant.updateMany({ where: { id: { in: reviewIds }, employeeId, status: 'ACTIVE' }, data: { transitionCaseId: caseId, decision: null, decisionNote: null, decidedById: null, decidedAt: null, confirmedById: null, confirmedAt: null } });
  }
  if (toAdd.length) {
    await tx.accessGrant.createMany({ data: toAdd.map((system) => ({ organizationId, employeeId, system, status: 'PENDING_GRANT' as const, transitionCaseId: caseId })) });
  }
}

async function assertNoOpenCase(employeeId: string, types: ('INTERNAL' | 'OFFBOARDING' | 'ONBOARDING')[], message: string) {
  if (await db.transitionCase.findFirst({ where: { employeeId, type: { in: types }, status: { in: [...OPEN] } }, select: { id: true } })) throw conflict(message);
}

async function requireTemplate(user: AuthUser, id: string, type: 'INTERNAL' | 'OFFBOARDING') {
  const t = await db.workflowTemplate.findFirst({ where: { id, organizationId: user.organizationId, transitionType: type, isActive: true }, select: { id: true } });
  if (!t) throw fieldError('templateId', 'Choose an active template.');
  return t;
}

export async function createInternal(user: AuthUser, input: z.infer<typeof internalInput>) {
  const preview = await previewInternal(user, input);
  const e = await loadEmployee(user, input.employeeId);
  if (e.status !== 'ACTIVE') throw fieldError('employeeId', 'Internal moves are for active employees.');
  if (!preview.changes.length) throw fieldError('employeeId', 'Nothing changes. Set at least one new value.');
  if (daysBetween(new Date(), input.effectiveDate) < 0) throw fieldError('effectiveDate', 'Choose today or a future date.');
  await assertNoOpenCase(e.id, ['INTERNAL', 'OFFBOARDING'], 'This employee already has a move or departure in progress.');
  const template = await requireTemplate(user, input.templateId, 'INTERNAL');
  const owned = new Set(preview.responsibilities.map((r) => r.id));
  const transfer = input.transferResponsibilityIds.filter((id) => owned.has(id));

  const created = await db.$transaction(async (tx) => {
    const c = await tx.transitionCase.create({
      data: {
        organizationId: user.organizationId, type: 'INTERNAL', internalKind: input.internalKind, status: 'DRAFT', employeeId: e.id, targetDate: input.effectiveDate, notes: input.notes, createdById: user.id,
        // Snapshot of today, and the proposed state. The profile itself changes only on completion.
        fromJobTitle: e.jobTitle, fromDepartmentId: e.departmentId, fromRoleId: e.roleId, fromManagerId: e.managerId, fromLocation: e.location, fromWorkMode: e.workMode,
        toJobTitle: preview.proposed.jobTitle, toDepartmentId: preview.proposed.department?.id ?? null, toRoleId: preview.proposed.role?.id ?? null,
        toManagerId: preview.proposed.manager?.id ?? null, toLocation: preview.proposed.location, toWorkMode: preview.proposed.workMode,
        requirements: { create: [...preview.training.map((name) => ({ kind: 'TRAINING' as const, name })), ...preview.equipment.map((name) => ({ kind: 'EQUIPMENT' as const, name }))] },
      },
    });
    await linkResponsibilities(tx, c.id, transfer);
    await openAccessReview(tx, user.organizationId, c.id, e.id, preview.access.toReview.map((g) => g.id), preview.access.toAdd);
    // Manager tasks go to the new manager, who receives the employee.
    const owners = await resolveOwners(tx, { organizationId: user.organizationId, employeeId: e.id, managerEmployeeId: preview.proposed.manager?.id ?? e.managerId, preferredHrUserId: user.systemRole === 'HR' ? user.id : null });
    await instantiateWorkflow(tx, { transitionCaseId: c.id, templateId: template.id, targetDate: input.effectiveDate, owners });
    await audit(user, { action: 'transition.created', entityType: 'TransitionCase', entityId: c.id, employeeId: e.id, transitionCaseId: c.id, summary: `${user.name} drafted an internal move for ${e.fullName}` }, tx);
    return c;
  });
  return { id: created.id };
}

// ── Departure ──

export async function previewOffboarding(user: AuthUser, employeeId: string) {
  const e = await loadEmployee(user, employeeId);
  const employeeUser = await db.user.findFirst({ where: { employeeId: e.id }, select: { id: true } });
  const [responsibilities, grants, assets, knowledge, reports, pendingWork, successorFor] = await Promise.all([
    db.responsibility.findMany({ where: { ownerId: e.id }, select: responsibilitySummary, orderBy: [{ priority: 'desc' }, { name: 'asc' }] }),
    db.accessGrant.findMany({ where: { employeeId: e.id, status: 'ACTIVE' }, select: { id: true, system: true, level: true }, orderBy: { system: 'asc' } }),
    db.asset.findMany({ where: { employeeId: e.id, status: 'ASSIGNED' }, select: { id: true, name: true, assetTag: true, category: true }, orderBy: { name: 'asc' } }),
    db.knowledgeItem.findMany({ where: { ownerId: e.id }, select: { id: true, title: true, type: true, status: true, successor: { select: { fullName: true } } }, orderBy: { updatedAt: 'desc' } }),
    db.employee.findMany({ where: { managerId: e.id, status: { not: 'DEPARTED' } }, select: { id: true, fullName: true, jobTitle: true }, orderBy: { fullName: 'asc' } }),
    // Tasks they still owe on other people's transitions.
    employeeUser
      ? db.workflowTask.findMany({
          where: { assigneeId: employeeUser.id, status: { in: ['PENDING', 'IN_PROGRESS', 'BLOCKED'] }, workflow: { status: 'ACTIVE', transitionCase: { employeeId: { not: e.id } } } },
          select: { id: true, title: true, dueDate: true, isCritical: true, workflow: { select: { transitionCase: { select: { id: true, type: true, employee: { select: { fullName: true } } } } } } },
          orderBy: { dueDate: 'asc' },
        })
      : [],
    // Responsibilities they were lined up to inherit from someone else.
    db.responsibility.findMany({ where: { successors: { some: { employeeId: e.id } }, validationStatus: { not: 'VALIDATED' } }, select: { id: true, name: true, owner: { select: { fullName: true } } } }),
  ]);

  const undocumented = responsibilities.filter((r) => r.needsDocumentation || (!r.documentationUrl && r._count.knowledgeItems === 0));
  const withoutSuccessor = responsibilities.filter((r) => !r.proposedSuccessor);
  const projects = [...new Set(responsibilities.flatMap((r) => r.associatedProjects))].sort();
  const critical = responsibilities.filter((r) => r.priority === 'CRITICAL' || r.priority === 'HIGH');
  const customer = knowledge.filter((k) => k.type === 'CUSTOMER');

  return {
    employee: { id: e.id, fullName: e.fullName, jobTitle: e.jobTitle, avatarUrl: e.avatarUrl, status: e.status, department: e.department?.name ?? null, manager: e.manager, lastWorkingDay: e.lastWorkingDay },
    summary: {
      responsibilities: responsibilities.length, withoutSuccessor: withoutSuccessor.length, critical: critical.length, criticalWithoutSuccessor: critical.filter((r) => !r.proposedSuccessor).length,
      undocumented: undocumented.length, knowledgeNotVerified: knowledge.filter((k) => k.status !== 'VERIFIED').length,
      access: grants.length, assets: assets.length, directReports: reports.length, pendingWork: pendingWork.length,
    },
    responsibilities: responsibilities.map((r) => ({
      id: r.id, name: r.name, priority: r.priority, frequency: r.frequency, successor: r.proposedSuccessor, projects: r.associatedProjects, systems: r.associatedSystems,
      documented: !(r.needsDocumentation || (!r.documentationUrl && r._count.knowledgeItems === 0)), knowledgeItems: r._count.knowledgeItems,
    })),
    projects,
    pendingWork: pendingWork.map((t) => ({ id: t.id, title: t.title, dueDate: t.dueDate, isCritical: t.isCritical, caseId: t.workflow.transitionCase.id, caseType: t.workflow.transitionCase.type, forEmployee: t.workflow.transitionCase.employee.fullName })),
    knowledge: knowledge.map((k) => ({ id: k.id, title: k.title, type: k.type, status: k.status, successor: k.successor?.fullName ?? null })),
    customerRelationships: customer.map((k) => ({ id: k.id, title: k.title, successor: k.successor?.fullName ?? null })),
    access: grants, assets, directReports: reports,
    inheriting: successorFor.map((r) => ({ id: r.id, name: r.name, from: r.owner?.fullName ?? null })),
    // Be explicit about what the records cannot tell us.
    notTracked: [
      ...(grants.length === 0 ? ['No system access is recorded for this employee. Record it, or confirm with IT that they have none.'] : []),
      ...(assets.length === 0 ? ['No assets are recorded as assigned to this employee.'] : []),
      ...(responsibilities.length === 0 ? ['No responsibilities are recorded for this employee.'] : []),
      ...(customer.length === 0 ? ['Customer and stakeholder relationships are not recorded for this employee.'] : []),
      ...(projects.length === 0 && responsibilities.length > 0 ? ['No projects are linked to their responsibilities.'] : []),
    ],
  };
}

export async function createOffboarding(user: AuthUser, input: z.infer<typeof offboardingInput>) {
  const e = await loadEmployee(user, input.employeeId);
  if (e.status !== 'ACTIVE' && e.status !== 'ON_NOTICE') throw fieldError('employeeId', 'Offboarding is for current employees.');
  if (e.id === user.employeeId) throw fieldError('employeeId', 'You cannot start your own offboarding.');
  if (daysBetween(new Date(), input.lastWorkingDay) < 0) throw fieldError('lastWorkingDay', 'Choose today or a future date.');
  await assertNoOpenCase(e.id, ['OFFBOARDING'], 'This employee already has an offboarding in progress.');
  const template = await requireTemplate(user, input.templateId, 'OFFBOARDING');

  const created = await db.$transaction(async (tx) => {
    // A departure supersedes a move that has not happened yet.
    const moves = await tx.transitionCase.findMany({ where: { employeeId: e.id, type: 'INTERNAL', status: { in: [...OPEN] } }, select: { id: true } });
    if (moves.length) throw conflict('This employee has an internal move in progress. Cancel it before starting their offboarding.');

    const c = await tx.transitionCase.create({
      data: { organizationId: user.organizationId, type: 'OFFBOARDING', departureType: input.departureType, status: 'DRAFT', employeeId: e.id, targetDate: input.lastWorkingDay, notes: input.notes, createdById: user.id, fromManagerId: e.managerId },
    });
    const owned = await tx.responsibility.findMany({ where: { ownerId: e.id }, select: { id: true } });
    await linkResponsibilities(tx, c.id, owned.map((r) => r.id));
    const grants = await tx.accessGrant.findMany({ where: { employeeId: e.id, status: 'ACTIVE' }, select: { id: true } });
    await openAccessReview(tx, user.organizationId, c.id, e.id, grants.map((g) => g.id), []);
    const owners = await resolveOwners(tx, { organizationId: user.organizationId, employeeId: e.id, managerEmployeeId: e.managerId, preferredHrUserId: user.systemRole === 'HR' ? user.id : null });
    await instantiateWorkflow(tx, { transitionCaseId: c.id, templateId: template.id, targetDate: input.lastWorkingDay, owners });
    await audit(user, { action: 'transition.created', entityType: 'TransitionCase', entityId: c.id, employeeId: e.id, transitionCaseId: c.id, summary: `${user.name} drafted offboarding for ${e.fullName}` }, tx);
    return c;
  });
  return { id: created.id };
}

/** Undoes what opening a case put under review. Called when a case is cancelled. */
export async function releaseCase(tx: Tx, c: { id: string; type: string; employeeId: string }) {
  await tx.accessGrant.deleteMany({ where: { transitionCaseId: c.id, status: 'PENDING_GRANT' } });
  await tx.accessGrant.updateMany({ where: { transitionCaseId: c.id, status: 'ACTIVE' }, data: { transitionCaseId: null, decision: null, decisionNote: null, decidedById: null, decidedAt: null } });
  // Handovers not yet validated return to their owner untouched; validated ones stand.
  const pending = await tx.responsibility.findMany({ where: { transitionCaseId: c.id, validationStatus: { not: 'VALIDATED' } }, select: { id: true } });
  if (pending.length) {
    await tx.responsibilitySuccessor.deleteMany({ where: { responsibilityId: { in: pending.map((r) => r.id) } } });
    await tx.responsibility.updateMany({ where: { id: { in: pending.map((r) => r.id) } }, data: { transitionCaseId: null, transferPlan: 'UNDECIDED', proposedSuccessorId: null, teamDepartmentId: null, handoverStatus: 'NOT_STARTED', validationStatus: 'NOT_VALIDATED', handedOverAt: null } });
  }
  if (c.type === 'OFFBOARDING') {
    await tx.employee.updateMany({ where: { id: c.employeeId, status: 'ON_NOTICE' }, data: { status: 'ACTIVE', lastWorkingDay: null } });
  }
}

export async function impactRoutes(app: FastifyInstance) {
  const create = { preHandler: requirePermission('transitions:create') };
  app.post('/internal-transitions/preview', create, (req) => previewInternal(req.user, proposedState.parse(req.body)));
  app.post('/internal-transitions', create, async (req, reply) => reply.status(201).send(await createInternal(req.user, internalInput.parse(req.body))));
  app.get('/offboarding/preview/:id', create, (req) => previewOffboarding(req.user, z.object({ id: z.string() }).parse(req.params).id));
  app.post('/offboarding', create, async (req, reply) => reply.status(201).send(await createOffboarding(req.user, offboardingInput.parse(req.body))));
}
