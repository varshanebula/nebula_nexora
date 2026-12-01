import type { Prisma } from '@prisma/client';
import type { AuthUser } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { db } from '../../shared/db.js';
import { AppError, badRequest, conflict, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { caseScope, employeeScope } from '../../shared/scope.js';
import { readinessForCase, readinessInclude } from '../readiness/service.js';
import type { EmployeeInput, ListQuery } from './schemas.js';

const fieldError = (field: string, message: string) =>
  new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });

const listSelect = {
  id: true, employeeCode: true, fullName: true, email: true, avatarUrl: true, jobTitle: true,
  location: true, workMode: true, employmentType: true, joiningDate: true, status: true, isDemo: true,
  department: { select: { id: true, name: true } },
  manager: { select: { id: true, fullName: true } },
} satisfies Prisma.EmployeeSelect;

export async function listEmployees(user: AuthUser, q: ListQuery) {
  const contains = q.q ? { contains: q.q, mode: 'insensitive' as const } : undefined;
  const where: Prisma.EmployeeWhereInput = {
    AND: [
      await employeeScope(user),
      q.departmentId ? { departmentId: q.departmentId } : {},
      q.status ? { status: q.status } : {},
      q.location ? { location: q.location } : {},
      contains ? { OR: [{ fullName: contains }, { email: contains }, { employeeCode: contains }, { jobTitle: contains }] } : {},
    ],
  };
  const orderBy: Prisma.EmployeeOrderByWithRelationInput[] = [
    q.sort === 'department' ? { department: { name: q.order } } : { [q.sort]: q.order },
    { fullName: 'asc' }, // stable tie-break so pages never shuffle
  ];
  const [items, total] = await Promise.all([
    db.employee.findMany({ where, select: listSelect, orderBy, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    db.employee.count({ where }),
  ]);
  return { items, total, page: q.page, pageSize: q.pageSize };
}

/** Values for filters and form pickers. Departments and roles are org-wide reference data. */
export async function employeeOptions(user: AuthUser) {
  const org = { organizationId: user.organizationId };
  const scope = await employeeScope(user);
  const [departments, roles, locations, people] = await Promise.all([
    db.department.findMany({ where: org, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    db.role.findMany({ where: org, select: { id: true, title: true, departmentId: true, requirements: { select: { kind: true, name: true }, orderBy: { name: 'asc' } } }, orderBy: { title: 'asc' } }),
    db.employee.findMany({ where: scope, select: { location: true }, distinct: ['location'], orderBy: { location: 'asc' } }),
    // Manager picker: only people the user may see, and only those still employed.
    db.employee.findMany({
      where: { AND: [scope, { status: { in: ['ACTIVE', 'ON_NOTICE'] } }] },
      select: { id: true, fullName: true, jobTitle: true },
      orderBy: { fullName: 'asc' },
    }),
  ]);
  return { departments, roles, locations: locations.map((l) => l.location), people };
}

export async function getEmployeeProfile(user: AuthUser, id: string) {
  const scope = await employeeScope(user);
  const employee = await db.employee.findFirst({
    where: { AND: [scope, { id }] },
    include: {
      department: { select: { id: true, name: true } },
      role: { select: { id: true, title: true, level: true, requirements: { select: { kind: true, name: true }, orderBy: { name: 'asc' } } } },
      manager: { select: { id: true, fullName: true, jobTitle: true, avatarUrl: true } },
      reports: { select: { id: true, fullName: true, jobTitle: true, avatarUrl: true, status: true }, orderBy: { fullName: 'asc' } },
      responsibilities: {
        select: {
          id: true, name: true, description: true, priority: true, frequency: true, associatedProjects: true, associatedSystems: true,
          handoverStatus: true, needsDocumentation: true, proposedSuccessor: { select: { id: true, fullName: true } },
        },
        orderBy: [{ priority: 'desc' }, { name: 'asc' }],
      },
      knowledgeOwned: {
        select: { id: true, title: true, type: true, status: true, updatedAt: true, successor: { select: { id: true, fullName: true } } },
        orderBy: { updatedAt: 'desc' },
      },
      documents: {
        // Proof for personal details is listed with those details, not here.
        where: { employeeDetailId: null },
        select: { id: true, name: true, mimeType: true, sizeBytes: true, createdAt: true, uploadedBy: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
      },
      user: { select: { id: true, isActive: true } },
      invites: { where: { acceptedAt: null, expiresAt: { gt: new Date() } }, select: { expiresAt: true }, take: 1 },
    },
  });
  if (!employee) throw notFound('Employee');

  // Transition history and activity are limited to cases the viewer may see.
  const visibleCases = await caseScope(user);
  const [cases, activity] = await Promise.all([
    db.transitionCase.findMany({
      where: { AND: [visibleCases, { employeeId: id }] },
      include: { workflow: { include: readinessInclude }, toDepartment: { select: { name: true } }, fromDepartment: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
    }),
    db.activityLog.findMany({
      // Activity on a transition is shown only to people who may see that transition.
      where: { organizationId: user.organizationId, employeeId: id, NOT: [{ action: { startsWith: 'auth.' } }, { action: { in: ['document.downloaded', 'document.viewed', 'detail.viewed'] } }], OR: [{ transitionCaseId: null }, { transitionCase: visibleCases }] },
      select: { id: true, summary: true, action: true, createdAt: true, actor: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 30,
    }),
  ]);

  const { organizationId: _org, user: login, invites, personalEmail, ...rest } = employee;
  const sensitive = can(user.systemRole, 'employees:view_sensitive') || user.employeeId === id;
  return {
    ...rest,
    // A personal address is contact data: shown to HR and to the person themself.
    personalEmail: sensitive ? personalEmail : null,
    hasLogin: !!login,
    inviteExpiresAt: invites[0]?.expiresAt ?? null,
    canInvite: can(user.systemRole, 'employees:update') && !login && employee.status !== 'DEPARTED',
    canSeeDetails: sensitive,
    transitions: cases.map((c) => {
      const open = c.status === 'ACTIVE';
      const readiness = open ? readinessForCase(c.workflow, c.targetDate) : null;
      return {
        id: c.id, type: c.type, internalKind: c.internalKind, departureType: c.departureType, status: c.status,
        targetDate: c.targetDate, createdAt: c.createdAt, completedAt: c.completedAt,
        fromJobTitle: c.fromJobTitle, toJobTitle: c.toJobTitle,
        fromDepartment: c.fromDepartment?.name ?? null, toDepartment: c.toDepartment?.name ?? null,
        totalTasks: c.workflow?.tasks.filter((t) => t.status !== 'SKIPPED').length ?? 0,
        completedTasks: c.workflow?.tasks.filter((t) => t.status === 'COMPLETED').length ?? 0,
        readiness: readiness && { score: readiness.score, status: readiness.status, blockers: readiness.blockers.length, risks: readiness.risks.length },
      };
    }),
    activity: activity.map((a) => ({ id: a.id, summary: a.summary, action: a.action, createdAt: a.createdAt, actorName: a.actor?.name ?? 'System' })),
    canEdit: can(user.systemRole, 'employees:update'),
    canDelete: can(user.systemRole, 'employees:delete'),
  };
}

/** Checks that referenced records belong to this organisation and the reporting line stays a tree. */
export async function validateReferences(user: AuthUser, input: EmployeeInput, selfId?: string) {
  const org = { organizationId: user.organizationId };
  if (!(await db.department.findFirst({ where: { ...org, id: input.departmentId }, select: { id: true } }))) {
    throw fieldError('departmentId', 'Choose a department.');
  }
  if (input.roleId && !(await db.role.findFirst({ where: { ...org, id: input.roleId }, select: { id: true } }))) {
    throw fieldError('roleId', 'Choose a valid role.');
  }
  if (input.managerId) {
    if (input.managerId === selfId) throw fieldError('managerId', 'An employee cannot be their own manager.');
    const manager = await db.employee.findFirst({ where: { ...org, id: input.managerId }, select: { id: true } });
    if (!manager) throw fieldError('managerId', 'Choose a valid manager.');
    if (selfId) {
      // Walk up from the proposed manager; meeting ourselves would create a loop.
      let cursor: string | null = input.managerId;
      for (let depth = 0; cursor && depth < 50; depth++) {
        const next: { managerId: string | null } | null = await db.employee.findUnique({ where: { id: cursor }, select: { managerId: true } });
        cursor = next?.managerId ?? null;
        if (cursor === selfId) throw fieldError('managerId', 'This person reports to the employee, so they cannot be their manager.');
      }
    }
  }
}

export async function nextEmployeeCode(organizationId: string): Promise<string> {
  const codes = await db.employee.findMany({ where: { organizationId }, select: { employeeCode: true } });
  let prefix = 'EMP-';
  let max = 1000;
  for (const { employeeCode } of codes) {
    const m = /^(.*?)(\d+)$/.exec(employeeCode);
    if (m && Number(m[2]) >= max) {
      prefix = m[1]!;
      max = Number(m[2]);
    }
  }
  return `${prefix}${max + 1}`;
}

export async function createEmployee(user: AuthUser, input: EmployeeInput) {
  await validateReferences(user, input);
  const { employeeCode, ...data } = input;
  const code = employeeCode || (await nextEmployeeCode(user.organizationId));
  try {
    return await db.$transaction(async (tx) => {
      const created = await tx.employee.create({ data: { ...data, employeeCode: code, organizationId: user.organizationId } });
      await audit(user, { action: 'employee.created', entityType: 'Employee', entityId: created.id, summary: `${user.name} added ${created.fullName} to the directory`, employeeId: created.id }, tx);
      return { id: created.id };
    });
  } catch (err) {
    throw uniqueToFieldError(err);
  }
}

export async function updateEmployee(user: AuthUser, id: string, input: EmployeeInput) {
  const existing = await db.employee.findFirst({ where: { AND: [await employeeScope(user), { id }] } });
  if (!existing) throw notFound('Employee');
  await validateReferences(user, input, id);
  const { employeeCode, ...data } = input;

  const tracked = ['fullName', 'email', 'jobTitle', 'departmentId', 'roleId', 'managerId', 'employmentType', 'location', 'workMode', 'status'] as const;
  const changed = tracked.filter((k) => existing[k] !== data[k]);
  if (existing.joiningDate.getTime() !== data.joiningDate.getTime()) (changed as string[]).push('joiningDate');

  try {
    await db.$transaction(async (tx) => {
      await tx.employee.update({ where: { id }, data: { ...data, employeeCode: employeeCode || existing.employeeCode } });
      await audit(
        user,
        {
          action: 'employee.updated', entityType: 'Employee', entityId: id, employeeId: id,
          summary: `${user.name} updated ${data.fullName}'s profile`,
          // Field names only — values of HR fields stay out of the feed.
          metadata: { changed },
        },
        tx,
      );
    });
  } catch (err) {
    throw uniqueToFieldError(err);
  }
  return { id };
}

/**
 * Deleting removes a record entered by mistake. Anyone with history must be
 * kept (mark them Departed instead), so their audit trail survives.
 */
export async function deleteEmployee(user: AuthUser, id: string) {
  const employee = await db.employee.findFirst({
    where: { AND: [await employeeScope(user), { id }] },
    select: {
      id: true, fullName: true,
      user: { select: { id: true } },
      _count: { select: { transitionCases: true, reports: true, responsibilities: true, knowledgeOwned: true, documents: true } },
    },
  });
  if (!employee) throw notFound('Employee');
  if (employee.id === user.employeeId) throw badRequest('You cannot delete your own employee record.');

  const c = employee._count;
  const reasons = [
    c.transitionCases && `${c.transitionCases} transition${c.transitionCases === 1 ? '' : 's'}`,
    c.reports && `${c.reports} direct report${c.reports === 1 ? '' : 's'}`,
    c.responsibilities && `${c.responsibilities} responsibilit${c.responsibilities === 1 ? 'y' : 'ies'}`,
    c.knowledgeOwned && `${c.knowledgeOwned} knowledge item${c.knowledgeOwned === 1 ? '' : 's'}`,
    c.documents && `${c.documents} document${c.documents === 1 ? '' : 's'}`,
    employee.user && 'a login account',
  ].filter(Boolean);
  if (reasons.length) {
    throw conflict(`${employee.fullName} has ${reasons.join(', ')} and cannot be deleted. Set their status to Departed to keep the history.`);
  }

  await db.$transaction(async (tx) => {
    await tx.employee.delete({ where: { id } });
    await audit(user, { action: 'employee.deleted', entityType: 'Employee', entityId: id, summary: `${user.name} deleted the employee record for ${employee.fullName}` }, tx);
  });
}

export function uniqueToFieldError(err: unknown) {
  if (typeof err === 'object' && err && 'code' in err && err.code === 'P2002') {
    const target = String((err as { meta?: { target?: unknown } }).meta?.target ?? '');
    if (target.includes('email')) return fieldError('email', 'Another employee already uses this email.');
    if (target.includes('employeeCode')) return fieldError('employeeCode', 'This employee ID is already in use.');
  }
  return err;
}
