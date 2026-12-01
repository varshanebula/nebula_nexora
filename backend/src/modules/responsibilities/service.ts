import type { Prisma } from '@prisma/client';
import { startOfDay } from '../../shared/dates.js';
import { allocationTotals } from '../projects/service.js';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { db } from '../../shared/db.js';
import { AppError, conflict, forbidden, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { canManageEmployee, employeeScope } from '../../shared/scope.js';
import { caseLink, notify } from '../notifications/service.js';

type Tx = Prisma.TransactionClient;
const OPEN = ['DRAFT', 'PENDING_APPROVAL', 'ACTIVE'] as const;
const fieldError = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });

export const responsibilityInput = z.object({
  name: z.string().trim().min(3, 'Give the responsibility a name.').max(120),
  description: z.string().trim().max(1000).nullish().transform((v) => v || null),
  ownerId: z.string().nullish().transform((v) => v || null),
  departmentId: z.string().nullish().transform((v) => v || null),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']),
  frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'AD_HOC']),
  associatedProjects: z.array(z.string().trim().min(1).max(80)).max(15).default([]),
  associatedSystems: z.array(z.string().trim().min(1).max(80)).max(15).default([]),
  documentationUrl: z.union([z.literal(''), z.url('Enter a full link, starting with https://')]).nullish().transform((v) => v || null),
  needsDocumentation: z.boolean().default(false),
});
export type ResponsibilityInput = z.infer<typeof responsibilityInput>;

export const planInput = z.object({
  transferPlan: z.enum(['UNDECIDED', 'TRANSFER', 'SPLIT', 'TEAM', 'UNASSIGNED']),
  successorIds: z.array(z.string()).max(6).default([]),
  teamDepartmentId: z.string().nullish().transform((v) => v || null),
  needsDocumentation: z.boolean().optional(),
});
export type PlanInput = z.infer<typeof planInput>;

export const listQuery = z.object({
  q: z.string().trim().max(80).optional(),
  departmentId: z.string().optional(),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
  state: z.enum(['all', 'no_successor', 'in_migration', 'unowned', 'needs_documentation']).default('all'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(15),
});

const person = { select: { id: true, fullName: true, jobTitle: true, avatarUrl: true } } satisfies Prisma.EmployeeDefaultArgs;
export const responsibilityInclude = {
  owner: person,
  department: { select: { id: true, name: true } },
  teamDepartment: { select: { id: true, name: true } },
  successors: { select: { employee: person } },
  validatedBy: { select: { name: true } },
  transitionCase: { select: { id: true, type: true, status: true, targetDate: true, employeeId: true, employee: { select: { fullName: true } } } },
  _count: { select: { knowledgeItems: true } },
} satisfies Prisma.ResponsibilityInclude;
type Row = Prisma.ResponsibilityGetPayload<{ include: typeof responsibilityInclude }>;

/** Who may see a responsibility: org-wide roles, or it involves someone in your scope (owner or successor). */
async function visibility(user: AuthUser): Promise<Prisma.ResponsibilityWhereInput> {
  const org = { organizationId: user.organizationId };
  if (can(user.systemRole, 'employees:view_all')) return org;
  const scope = await employeeScope(user);
  return { ...org, OR: [{ owner: scope }, ...(user.employeeId ? [{ successors: { some: { employeeId: user.employeeId } } }] : [])] };
}

/** Managing means changing the record or its plan: HR/admin anywhere, managers for their reporting line. */
async function canManage(user: AuthUser, r: { ownerId: string | null; transitionCase?: { employeeId: string } | null }): Promise<boolean> {
  if (!can(user.systemRole, 'responsibilities:manage')) return false;
  if (can(user.systemRole, 'employees:view_all')) return true;
  // After a handover the owner has changed; the person in transition still anchors who manages it.
  const anchor = r.transitionCase?.employeeId ?? r.ownerId;
  return anchor ? canManageEmployee(user, anchor) : false;
}

function present(user: AuthUser, r: Row, manage: boolean) {
  const successors = r.successors.map((s) => s.employee);
  // While a transition is still a draft, only the people managing it see that a handover is planned.
  const inMigration = !!r.transitionCase && (r.transitionCase.status === 'ACTIVE' || (manage && (OPEN as readonly string[]).includes(r.transitionCase.status)));
  const mine = !!user.employeeId && successors.some((s) => s.id === user.employeeId);
  const personOut = r.transitionCase?.employeeId;
  return {
    id: r.id, name: r.name, description: r.description, priority: r.priority, frequency: r.frequency,
    associatedProjects: r.associatedProjects, associatedSystems: r.associatedSystems, documentationUrl: r.documentationUrl,
    needsDocumentation: r.needsDocumentation, knowledgeItems: r._count.knowledgeItems, isDemo: r.isDemo,
    owner: r.owner, department: r.department, teamDepartment: r.teamDepartment,
    transferPlan: inMigration || r.validationStatus === 'VALIDATED' ? r.transferPlan : 'UNDECIDED',
    successors: inMigration || r.validationStatus === 'VALIDATED' ? successors : [],
    handoverStatus: r.handoverStatus, validationStatus: r.validationStatus,
    handedOverAt: r.handedOverAt, validatedAt: r.validatedAt, validatedBy: r.validatedBy?.name ?? null,
    transition: inMigration ? { id: r.transitionCase!.id, type: r.transitionCase!.type, targetDate: r.transitionCase!.targetDate, employeeName: r.transitionCase!.employee.fullName } : null,
    can: {
      edit: manage,
      plan: manage && inMigration && r.validationStatus !== 'VALIDATED',
      // The person handing over (or whoever manages it) says the handover is done.
      handOver: inMigration && r.transferPlan !== 'UNDECIDED' && r.handoverStatus !== 'HANDED_OVER' && (manage || (!!user.employeeId && user.employeeId === personOut)),
      // Whoever takes it on validates; a manager can do so for a team, an unassigned item, or a successor without a login.
      validate: inMigration && r.handoverStatus === 'HANDED_OVER' && r.validationStatus !== 'VALIDATED' && (mine || manage),
      validatesAsSuccessor: mine,
    },
  };
}

export async function listResponsibilities(user: AuthUser, q: z.infer<typeof listQuery>) {
  const contains = q.q ? { contains: q.q, mode: 'insensitive' as const } : undefined;
  // Filters must not reveal a draft either.
  const open = can(user.systemRole, 'employees:view_all') ? [...OPEN] : (['ACTIVE'] as const).slice();
  const state: Prisma.ResponsibilityWhereInput =
    q.state === 'no_successor' ? { successors: { none: {} }, transferPlan: { notIn: ['TEAM'] }, OR: [{ ownerId: null }, { transitionCase: { status: { in: open } } }] }
    : q.state === 'in_migration' ? { transitionCase: { status: { in: open } } }
    : q.state === 'unowned' ? { ownerId: null, teamDepartmentId: null }
    : q.state === 'needs_documentation' ? { needsDocumentation: true }
    : {};
  const where: Prisma.ResponsibilityWhereInput = {
    AND: [
      await visibility(user), state,
      q.departmentId ? { departmentId: q.departmentId } : {},
      q.priority ? { priority: q.priority } : {},
      contains ? { OR: [{ name: contains }, { description: contains }, { owner: { fullName: contains } }] } : {},
    ],
  };
  const [rows, total] = await Promise.all([
    db.responsibility.findMany({ where, include: responsibilityInclude, orderBy: [{ priority: 'desc' }, { name: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    db.responsibility.count({ where }),
  ]);
  const items = await Promise.all(rows.map(async (r) => present(user, r, await canManage(user, r))));
  return { items, total, page: q.page, pageSize: q.pageSize, canCreate: can(user.systemRole, 'responsibilities:manage') };
}

/** Everything currently moving between people, grouped by the transition that is moving it. */
export async function migrationWorkspace(user: AuthUser) {
  const rows = await db.responsibility.findMany({
    where: { AND: [await visibility(user), { transitionCase: { status: { in: [...OPEN] } } }] },
    include: responsibilityInclude,
    orderBy: [{ priority: 'desc' }, { name: 'asc' }],
  });
  const groups = new Map<string, { transition: NonNullable<ReturnType<typeof present>['transition']> & { status: string }; items: ReturnType<typeof present>[] }>();
  for (const r of rows) {
    const item = present(user, r, await canManage(user, r));
    if (!item.transition) continue; // a draft this user does not manage
    const key = r.transitionCase!.id;
    if (!groups.has(key)) groups.set(key, { transition: { ...item.transition!, status: r.transitionCase!.status }, items: [] });
    groups.get(key)!.items.push(item);
  }
  return [...groups.values()].sort((a, b) => new Date(a.transition.targetDate).getTime() - new Date(b.transition.targetDate).getTime());
}

async function load(user: AuthUser, id: string) {
  const r = await db.responsibility.findFirst({ where: { AND: [await visibility(user), { id }] }, include: responsibilityInclude });
  if (!r) throw notFound('Responsibility');
  return { r, manage: await canManage(user, r) };
}

export async function getResponsibility(user: AuthUser, id: string) {
  const { r, manage } = await load(user, id);
  return present(user, r, manage);
}

async function validateRefs(user: AuthUser, input: ResponsibilityInput) {
  const org = { organizationId: user.organizationId };
  if (input.ownerId) {
    const owner = await db.employee.findFirst({ where: { ...org, id: input.ownerId, status: { not: 'DEPARTED' } }, select: { id: true } });
    if (!owner) throw fieldError('ownerId', 'Choose a current employee.');
    if (!(await canManageEmployee(user, owner.id))) throw fieldError('ownerId', 'You can only assign responsibilities to people in your reporting line.');
  } else if (!can(user.systemRole, 'employees:view_all')) {
    throw fieldError('ownerId', 'Choose an owner.');
  }
  if (input.departmentId && !(await db.department.findFirst({ where: { ...org, id: input.departmentId }, select: { id: true } }))) throw fieldError('departmentId', 'Choose a department.');
}

export async function createResponsibility(user: AuthUser, input: ResponsibilityInput) {
  await validateRefs(user, input);
  const created = await db.$transaction(async (tx) => {
    const r = await tx.responsibility.create({ data: { ...input, organizationId: user.organizationId } });
    await audit(user, { action: 'responsibility.created', entityType: 'Responsibility', entityId: r.id, employeeId: r.ownerId, summary: `${user.name} added the responsibility “${r.name}”` }, tx);
    return r;
  });
  return { id: created.id };
}

export async function updateResponsibility(user: AuthUser, id: string, input: ResponsibilityInput) {
  const { r, manage } = await load(user, id);
  if (!manage) throw forbidden();
  if (present(user, r, manage).transition && input.ownerId !== r.ownerId) throw conflict('This responsibility is being handed over. Change its owner through the handover instead.');
  await validateRefs(user, input);
  await db.$transaction(async (tx) => {
    await tx.responsibility.update({ where: { id }, data: input });
    await audit(user, { action: 'responsibility.updated', entityType: 'Responsibility', entityId: id, employeeId: input.ownerId, summary: `${user.name} updated the responsibility “${input.name}”` }, tx);
  });
  return { id };
}

export async function deleteResponsibility(user: AuthUser, id: string) {
  const { r, manage } = await load(user, id);
  if (!manage) throw forbidden();
  if (present(user, r, manage).transition) throw conflict('This responsibility is part of a transition in progress and cannot be deleted.');
  if (r._count.knowledgeItems) throw conflict('Knowledge has been captured for this responsibility, so it is kept. Reassign it instead.');
  await db.$transaction(async (tx) => {
    await tx.responsibility.delete({ where: { id } });
    await audit(user, { action: 'responsibility.deleted', entityType: 'Responsibility', entityId: id, employeeId: r.ownerId, summary: `${user.name} deleted the responsibility “${r.name}”` }, tx);
  });
}

// ── Migration ──

const PLAN_TEXT = { TRANSFER: 'will transfer to', SPLIT: 'will be split between', TEAM: 'will be owned by the team', UNASSIGNED: 'will be left unassigned', UNDECIDED: 'has no plan' } as const;

/** Decide what happens to a responsibility. Suggestions only ever arrive here through a person choosing them. */
export async function setPlan(user: AuthUser, id: string, input: PlanInput) {
  const { r, manage } = await load(user, id);
  if (!manage) throw forbidden();
  const view = present(user, r, manage);
  if (!view.transition) throw conflict('A plan can only be set while the owner is in a transition.');
  if (r.validationStatus === 'VALIDATED') throw conflict('This handover has already been validated.');

  const ids = [...new Set(input.successorIds)];
  const needs = { TRANSFER: [1, 1], SPLIT: [2, 6], TEAM: [0, 0], UNASSIGNED: [0, 0], UNDECIDED: [0, 0] }[input.transferPlan] as [number, number];
  if (ids.length < needs[0] || ids.length > needs[1]) {
    throw fieldError('successorIds', input.transferPlan === 'TRANSFER' ? 'Choose one person to take this on.' : input.transferPlan === 'SPLIT' ? 'Choose at least two people to share this.' : 'This plan has no individual successors.');
  }
  if (input.transferPlan === 'TEAM') {
    if (!input.teamDepartmentId || !(await db.department.findFirst({ where: { id: input.teamDepartmentId, organizationId: user.organizationId }, select: { id: true } }))) throw fieldError('teamDepartmentId', 'Choose the team that takes this on.');
  }
  const outgoing = r.transitionCase!.employeeId;
  if (ids.length) {
    if (ids.includes(outgoing)) throw fieldError('successorIds', 'The person handing over cannot be their own successor.');
    const valid = await db.employee.findMany({
      where: { id: { in: ids }, organizationId: user.organizationId, status: { in: ['ACTIVE', 'PRE_JOINING'] }, transitionCases: { none: { type: 'OFFBOARDING', status: { in: [...OPEN] } } } },
      select: { id: true },
    });
    if (valid.length !== ids.length) throw fieldError('successorIds', 'Choose current employees who are not leaving.');
  }
  const previous = r.successors.map((s) => s.employee.id).sort().join(',');
  const changedPeople = previous !== [...ids].sort().join(',');
  const decided = input.transferPlan !== 'UNDECIDED';

  await db.$transaction(async (tx) => {
    await tx.responsibilitySuccessor.deleteMany({ where: { responsibilityId: id } });
    if (ids.length) await tx.responsibilitySuccessor.createMany({ data: ids.map((employeeId) => ({ responsibilityId: id, employeeId })) });
    await tx.responsibility.update({
      where: { id },
      data: {
        transferPlan: input.transferPlan, proposedSuccessorId: ids[0] ?? null,
        teamDepartmentId: input.transferPlan === 'TEAM' ? input.teamDepartmentId : null,
        needsDocumentation: input.needsDocumentation ?? r.needsDocumentation,
        // A changed plan has to be handed over and validated again.
        ...(changedPeople || input.transferPlan !== r.transferPlan ? { handoverStatus: decided ? 'IN_PROGRESS' : 'NOT_STARTED', validationStatus: 'NOT_VALIDATED', handedOverAt: null } : {}),
      },
    });
    const names = ids.length ? (await tx.employee.findMany({ where: { id: { in: ids } }, select: { fullName: true } })).map((e) => e.fullName).join(' and ') : '';
    await audit(user, { action: 'responsibility.planned', entityType: 'Responsibility', entityId: id, employeeId: outgoing, transitionCaseId: r.transitionCase!.id, summary: `${user.name} decided “${r.name}” ${PLAN_TEXT[input.transferPlan]}${names ? ` ${names}` : ''}` }, tx);

    if (changedPeople && ids.length) {
      const users = await tx.user.findMany({ where: { employeeId: { in: ids }, isActive: true }, select: { id: true, employeeId: true } });
      const link = caseLink(r.transitionCase!.type, r.transitionCase!.id);
      await notify(user.organizationId, users.filter((u) => u.id !== user.id).map((u) => ({ userId: u.id, type: 'RESPONSIBILITY_REASSIGNED' as const, title: `You are proposed to take on “${r.name}”`, body: `From ${r.transitionCase!.employee.fullName}. You will be asked to validate the handover.`, link })), tx);
      // "Successor" tasks on the case go to the first successor who has a login.
      const first = users.find((u) => u.employeeId === ids[0]) ?? users[0];
      if (first) await tx.workflowTask.updateMany({ where: { workflow: { transitionCaseId: r.transitionCase!.id }, ownerRole: 'SUCCESSOR', assigneeId: null, status: { in: ['PENDING', 'IN_PROGRESS'] } }, data: { assigneeId: first.id } });
    }
  });
  return { ok: true };
}

export async function markHandedOver(user: AuthUser, id: string) {
  const { r, manage } = await load(user, id);
  const view = present(user, r, manage);
  if (!view.transition) throw conflict('This responsibility is not in a transition.');
  if (!view.can.handOver) {
    if (r.transferPlan === 'UNDECIDED') throw conflict('Decide the plan before marking this as handed over.');
    if (r.handoverStatus === 'HANDED_OVER') throw conflict('This is already marked as handed over.');
    throw forbidden('Only the person handing over, or someone managing this transition, can do this.');
  }
  await db.$transaction(async (tx) => {
    await tx.responsibility.update({ where: { id }, data: { handoverStatus: 'HANDED_OVER', handedOverAt: new Date(), validationStatus: 'PENDING' } });
    await audit(user, { action: 'responsibility.handed_over', entityType: 'Responsibility', entityId: id, employeeId: r.transitionCase!.employeeId, transitionCaseId: r.transitionCase!.id, summary: `${user.name} marked “${r.name}” as handed over` }, tx);
    const users = await tx.user.findMany({ where: { employeeId: { in: r.successors.map((s) => s.employee.id) }, isActive: true, id: { not: user.id } }, select: { id: true } });
    await notify(user.organizationId, users.map((u) => ({ userId: u.id, type: 'KNOWLEDGE_VALIDATION_REQUIRED' as const, title: `Confirm the handover of “${r.name}”`, body: 'Validate it once you are confident you can take it on.', link: caseLink(r.transitionCase!.type, r.transitionCase!.id) })), tx);
  });
  return { ok: true };
}

/**
 * The person taking it on confirms they can. Only now does ownership move —
 * a plan or a document alone never transfers a responsibility.
 */
export async function validateHandover(user: AuthUser, id: string, note?: string) {
  const { r, manage } = await load(user, id);
  const view = present(user, r, manage);
  if (!view.transition) throw conflict('This responsibility is not in a transition.');
  if (r.validationStatus === 'VALIDATED') throw conflict('This handover has already been validated.');
  if (r.handoverStatus !== 'HANDED_OVER') throw conflict('This has not been marked as handed over yet.');
  if (!view.can.validate) throw forbidden('Only the person taking this on, or someone managing the transition, can validate it.');
  const onBehalf = !view.can.validatesAsSuccessor;
  // Validating for someone else, or accepting that nobody owns it, must be explained.
  if (onBehalf && (!note || note.length < 5)) throw fieldError('note', r.transferPlan === 'UNASSIGNED' ? 'Explain why it is acceptable to leave this unassigned.' : 'Explain why you are validating on behalf of the successor.');

  const newOwner = r.transferPlan === 'TRANSFER' || r.transferPlan === 'SPLIT' ? (r.successors[0]?.employee.id ?? null) : null;
  await db.$transaction(async (tx) => {
    const { count } = await tx.responsibility.updateMany({ where: { id, validationStatus: { not: 'VALIDATED' }, handoverStatus: 'HANDED_OVER' }, data: { validationStatus: 'VALIDATED', validatedAt: new Date(), validatedById: user.id, ownerId: newOwner } });
    if (count === 0) throw conflict('This handover has already been validated.');
    const outcome = newOwner ? `now owned by ${r.successors.map((s) => s.employee.fullName).join(' and ')}` : r.transferPlan === 'TEAM' ? `now owned by the ${r.teamDepartment?.name ?? 'team'} team` : 'now unassigned';
    await audit(user, { action: 'responsibility.validated', entityType: 'Responsibility', entityId: id, employeeId: r.transitionCase!.employeeId, transitionCaseId: r.transitionCase!.id, summary: `${user.name} validated the handover of “${r.name}” — ${outcome}`, metadata: note ? { reason: note, onBehalf } : undefined }, tx);
  });
  return { ok: true };
}

/**
 * Possible successors, ranked from recorded facts only: department, role,
 * skills and current load. Returned as suggestions; a person must choose.
 */
export async function suggestSuccessors(user: AuthUser, id: string) {
  const { r, manage } = await load(user, id);
  if (!manage) throw forbidden();
  const outgoingId = r.transitionCase?.employeeId ?? r.ownerId;
  const outgoing = outgoingId ? await db.employee.findUnique({ where: { id: outgoingId }, select: { departmentId: true, roleId: true, managerId: true, skills: true } }) : null;

  const candidates = await db.employee.findMany({
    where: { organizationId: user.organizationId, status: 'ACTIVE', id: { not: outgoingId ?? undefined }, transitionCases: { none: { type: 'OFFBOARDING', status: { in: [...OPEN] } } } },
    select: { id: true, fullName: true, jobTitle: true, avatarUrl: true, departmentId: true, roleId: true, managerId: true, skills: true, _count: { select: { responsibilities: true, successorRows: true } } },
  });
  // How much of each candidate's time is already planned on projects today.
  const planned = await allocationTotals(candidates.map((c) => c.id), startOfDay());
  const lower = (xs: string[]) => xs.map((x) => x.toLowerCase());
  const wanted = new Set([...lower(outgoing?.skills ?? []), ...lower(r.associatedSystems)]);
  const departmentId = r.departmentId ?? outgoing?.departmentId;

  const scored = candidates.map((c) => {
    const reasons: string[] = [];
    let score = 0;
    if (departmentId && c.departmentId === departmentId) { score += 3; reasons.push('Same department'); }
    if (outgoing?.roleId && c.roleId === outgoing.roleId) { score += 3; reasons.push('Same role'); }
    const shared = c.skills.filter((s) => wanted.has(s.toLowerCase()));
    if (shared.length) { score += Math.min(shared.length, 3) * 2; reasons.push(`Relevant skills: ${shared.slice(0, 3).join(', ')}`); }
    if (outgoing?.managerId && c.managerId === outgoing.managerId) { score += 1; reasons.push('Same manager'); }
    const load = c._count.responsibilities + c._count.successorRows;
    score -= Math.floor(load / 2);
    const plannedPercent = planned.get(c.id) ?? 0;
    if (plannedPercent > 100) score -= 2; // already planned for more than their time
    return { id: c.id, fullName: c.fullName, jobTitle: c.jobTitle, avatarUrl: c.avatarUrl, reasons, load, plannedPercent, score, relevant: reasons.length > 0 };
  });
  const suggestions = scored.filter((s) => s.relevant).sort((a, b) => b.score - a.score || a.load - b.load).slice(0, 5).map(({ score: _s, relevant: _r, ...s }) => s);
  return {
    suggestions,
    basis: 'Ranked from recorded department, role, skills, how many responsibilities each person already holds and how much of their time is planned on projects. Nothing is assigned until you choose.',
    // Say plainly when there is not enough data to suggest anyone.
    missing: suggestions.length === 0 ? 'No one matches on department, role or skills. Skills may not be recorded for the people who could take this on.' : null,
  };
}

/** Puts a person's responsibilities under a transition, starting each handover from scratch. */
export async function linkResponsibilities(tx: Tx, caseId: string, ids: string[]) {
  if (!ids.length) return;
  await tx.responsibilitySuccessor.deleteMany({ where: { responsibilityId: { in: ids } } });
  await tx.responsibility.updateMany({
    where: { id: { in: ids } },
    data: { transitionCaseId: caseId, transferPlan: 'UNDECIDED', proposedSuccessorId: null, teamDepartmentId: null, handoverStatus: 'NOT_STARTED', validationStatus: 'NOT_VALIDATED', handedOverAt: null, validatedAt: null, validatedById: null },
  });
}

/** Responsibilities being moved by one transition, with what the current user may do to each. */
export async function caseResponsibilities(user: AuthUser, caseId: string) {
  const rows = await db.responsibility.findMany({ where: { organizationId: user.organizationId, transitionCaseId: caseId }, include: responsibilityInclude, orderBy: [{ priority: 'desc' }, { name: 'asc' }] });
  return Promise.all(rows.map(async (r) => present(user, r, await canManage(user, r))));
}
