import type { NotificationType, SystemRole } from '@prisma/client';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { db } from '../../shared/db.js';
import { forbidden, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { canManageEmployee, reportingLineIds } from '../../shared/scope.js';
import { isTimeZone } from '../../shared/tz.js';
import { notify } from '../notifications/service.js';
import { DEFAULT_POLICY, isoDate, type WorkPolicy } from './calc.js';

/** Shared by leave and attendance: the working-time policy, holidays, and who may approve what. */

export type ApprovalCapability = 'leave:manage' | 'attendance:manage' | 'timesheets:manage' | 'expenses:manage';

export const POLICY_KEY = 'work.policy';
export const policyInput = z.object({
  timezone: z.string().refine(isTimeZone, 'Choose a valid time zone.'),
  workdays: z.array(z.number().int().min(0).max(6)).min(1, 'Choose at least one working day.').max(7),
  minFullDayMinutes: z.number().int().min(60).max(960),
  minHalfDayMinutes: z.number().int().min(30).max(900),
}).refine((p) => p.minHalfDayMinutes < p.minFullDayMinutes, { path: ['minHalfDayMinutes'], message: 'A half day must be shorter than a full day.' });

export async function loadPolicy(organizationId: string): Promise<WorkPolicy> {
  const row = await db.organizationSetting.findUnique({ where: { organizationId_key: { organizationId, key: POLICY_KEY } } });
  const parsed = policyInput.safeParse(row?.value);
  return parsed.success ? { ...parsed.data, workdays: [...new Set(parsed.data.workdays)].sort() } : DEFAULT_POLICY;
}

/** Holidays in a range. `forLocation` gives the dates that apply to someone working there. */
export async function loadHolidays(organizationId: string, from: Date, to: Date) {
  const rows = await db.holiday.findMany({ where: { organizationId, date: { gte: from, lte: to } }, orderBy: { date: 'asc' } });
  const cache = new Map<string, Set<string>>();
  return {
    rows,
    forLocation(location: string): Set<string> {
      let set = cache.get(location);
      if (!set) {
        set = new Set(rows.filter((h) => h.location === '' || h.location === location).map((h) => isoDate(h.date)));
        cache.set(location, set);
      }
      return set;
    },
  };
}

/**
 * Whose requests this user may decide: everyone for people-operations roles,
 * otherwise their reporting line. Never their own.
 */
export async function approvableEmployeeIds(user: AuthUser, capability: ApprovalCapability): Promise<string[] | 'ALL'> {
  if (can(user.systemRole, capability)) return 'ALL';
  return user.employeeId ? reportingLineIds(user.employeeId) : [];
}

/** Throws unless the user may decide a request made by this employee. */
export async function assertCanDecide(user: AuthUser, employeeId: string, capability: ApprovalCapability, what: string) {
  if (user.employeeId === employeeId) throw forbidden('You cannot decide your own request.');
  if (!can(user.systemRole, capability) && !(await canManageEmployee(user, employeeId))) throw notFound(what);
}

/**
 * Tells whoever should decide a request: the employee's manager if they can sign
 * in, otherwise people operations. The requester is never notified of their own request.
 */
export async function notifyApprovers(organizationId: string, employeeId: string, n: { type: NotificationType; title: string; body?: string; link: string }, fallbackRoles: SystemRole[] = ['HR', 'ADMIN']) {
  const employee = await db.employee.findUnique({ where: { id: employeeId }, select: { user: { select: { id: true } }, manager: { select: { user: { select: { id: true, isActive: true } } } } } });
  const requester = employee?.user?.id;
  let recipients = employee?.manager?.user?.isActive ? [employee.manager.user.id] : [];
  if (!recipients.length) {
    const hr = await db.user.findMany({ where: { organizationId, isActive: true, systemRole: { in: fallbackRoles } }, select: { id: true } });
    recipients = hr.map((u) => u.id);
  }
  await notify(organizationId, recipients.filter((id) => id !== requester).map((userId) => ({ userId, ...n })));
}
