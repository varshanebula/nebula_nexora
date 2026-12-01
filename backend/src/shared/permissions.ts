import type { SystemRole } from '@prisma/client';

/**
 * Capability checks ("may this role do this kind of thing at all").
 * Record-level visibility ("which employees / cases") is enforced separately
 * in shared/scope.ts and both must pass.
 */
export const PERMISSIONS = [
  'employees:create',
  'employees:update',
  'employees:delete',
  'employees:view_all', // whole organisation rather than own scope
  'employees:view_sensitive', // identity, bank and contact details, and their proof documents
  'transitions:create',
  'transitions:approve',
  'transitions:view_all',
  'templates:manage',
  'responsibilities:manage',
  'knowledge:manage',
  'analytics:view',
  'settings:manage',
  'access:review', // decide what access is revoked, retained, granted or denied
  'access:apply', // record access and confirm a decided change was made
  'assets:manage',
  'leave:manage', // leave types, holidays, balance adjustments, and deciding anyone's leave
  'attendance:manage', // working-time policy, and deciding anyone's attendance correction
  'projects:manage', // create projects and plan who works on them
  'timesheets:manage', // see and decide anyone's timesheet, reopen approved ones, organisation-wide utilisation
  'payroll:view', // see salaries, payroll runs and anyone's payslip
  'payroll:prepare', // set salaries, adjustments and loans; calculate and submit a run; record payment
  'payroll:approve', // approve a run someone else prepared; change the payroll rates
  'expenses:manage', // see and decide anyone's expense claim; set the expense policy
  'helpdesk:agent', // handle helpdesk tickets for the team your role belongs to
  'performance:manage', // run review cycles and see every review once it is submitted or shared
  'policies:manage', // publish policies and notices, and see who has accepted them
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const HR: Permission[] = [
  'employees:view_sensitive',
  'employees:create',
  'employees:update',
  'employees:delete',
  'employees:view_all',
  'transitions:create',
  'transitions:approve',
  'transitions:view_all',
  'templates:manage',
  'responsibilities:manage',
  'knowledge:manage',
  'analytics:view',
  'assets:manage',
  'leave:manage',
  'attendance:manage',
  'projects:manage',
  'timesheets:manage',
  'payroll:view',
  'helpdesk:agent',
  'performance:manage',
  'policies:manage',
];

const MATRIX: Record<SystemRole, readonly Permission[]> = {
  ADMIN: PERMISSIONS,
  HR,
  // Managers act within their reporting line (scope), so approval is still scoped.
  MANAGER: ['transitions:create', 'transitions:approve', 'responsibilities:manage', 'projects:manage'],
  IT: ['access:apply', 'assets:manage', 'helpdesk:agent'],
  SECURITY: ['access:review'],
  EMPLOYEE: [],
  // Needs the directory to pay people, but not their identity documents or HR casework.
  PAYROLL: ['employees:view_all', 'payroll:view', 'payroll:prepare', 'expenses:manage', 'helpdesk:agent'],
};

export function permissionsFor(role: SystemRole): readonly Permission[] {
  return MATRIX[role];
}

export function can(role: SystemRole, permission: Permission): boolean {
  return MATRIX[role].includes(permission);
}
