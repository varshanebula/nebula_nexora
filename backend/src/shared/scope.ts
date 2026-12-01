import type { Prisma } from '@prisma/client';
import type { AuthUser } from './auth.js';
import { db } from './db.js';
import { can } from './permissions.js';

/**
 * Record-level visibility.
 *
 * HR and admins see the whole organisation. Everyone else sees:
 *   - themselves,
 *   - everyone in their reporting line (direct and indirect reports),
 *   - employees whose transition they hold a task on (e.g. IT preparing a laptop).
 *
 * Drafts and cases awaiting approval are visible only to org-wide roles and the
 * employee's reporting line: the person a case is about, and task owners, see it
 * once it is active. A departure must not be visible to its subject while it is
 * still being prepared.
 *
 * Every query that returns employee or transition data must go through these.
 */

const LIVE: ('ACTIVE' | 'COMPLETED')[] = ['ACTIVE', 'COMPLETED'];

export async function reportingLineIds(employeeId: string): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    WITH RECURSIVE line AS (
      SELECT id FROM "Employee" WHERE "managerId" = ${employeeId}
      UNION
      SELECT e.id FROM "Employee" e JOIN line l ON e."managerId" = l.id
    )
    SELECT id FROM line`;
  return rows.map((r) => r.id);
}

export async function employeeScope(user: AuthUser): Promise<Prisma.EmployeeWhereInput> {
  const org = { organizationId: user.organizationId };
  if (can(user.systemRole, 'employees:view_all')) return org;

  const ids = user.employeeId ? [user.employeeId, ...(await reportingLineIds(user.employeeId))] : [];
  return {
    ...org,
    OR: [
      { id: { in: ids } },
      { transitionCases: { some: { status: { in: LIVE }, workflow: { tasks: { some: { assigneeId: user.id } } } } } },
    ],
  };
}

export async function caseScope(user: AuthUser): Promise<Prisma.TransitionCaseWhereInput> {
  const org = { organizationId: user.organizationId };
  if (can(user.systemRole, 'transitions:view_all')) return org;

  const reports = user.employeeId ? await reportingLineIds(user.employeeId) : [];
  return {
    ...org,
    OR: [
      { employeeId: { in: reports } },
      ...(user.employeeId ? [{ employeeId: user.employeeId, status: { in: LIVE } }] : []),
      { status: { in: LIVE }, workflow: { tasks: { some: { assigneeId: user.id } } } },
    ],
  };
}

/** True if the user manages this employee (directly or indirectly) or has org-wide access. */
export async function canManageEmployee(user: AuthUser, employeeId: string): Promise<boolean> {
  if (can(user.systemRole, 'employees:view_all')) return true;
  if (!user.employeeId) return false;
  return (await reportingLineIds(user.employeeId)).includes(employeeId);
}
