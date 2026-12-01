import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { addDays } from '../../shared/dates.js';
import { db } from '../../shared/db.js';
import { AppError, conflict, forbidden, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { reportingLineIds } from '../../shared/scope.js';
import { localDate, localTime, zonedTime } from '../../shared/tz.js';
import { notify } from '../notifications/service.js';
import { dayStatus, eachDay, isoDate, leaveFraction, parseDate, type DayStatus, type WorkPolicy } from '../time/calc.js';
import { approvableEmployeeIds, assertCanDecide, loadHolidays, loadPolicy, notifyApprovers } from '../time/policy.js';

/**
 * Attendance.
 *
 * Employees clock in and out from the web. Each calendar day (in the
 * organisation's time zone) has one summary row plus the raw clock events,
 * which are never edited. A missed clock-out is not guessed: the day is flagged
 * and fixed through a correction that someone else approves.
 */

const fieldError = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });
const WORKING: ('ACTIVE' | 'ON_NOTICE')[] = ['ACTIVE', 'ON_NOTICE'];
const MAX_SHIFT_MINUTES = 16 * 60;
type Tx = Prisma.TransactionClient;
const lockEmployee = (tx: Tx, employeeId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`attendance:${employeeId}`}))`;
const minutesBetween = (a: Date, b: Date) => Math.max(0, Math.round((b.getTime() - a.getTime()) / 60_000));

async function workingEmployee(user: AuthUser) {
  if (!user.employeeId) throw forbidden('Your login is not linked to an employee record, so it has no attendance.');
  const employee = await db.employee.findUniqueOrThrow({ where: { id: user.employeeId }, select: { id: true, fullName: true, status: true, joiningDate: true, lastWorkingDay: true, location: true } });
  return employee;
}

// ── Clock in / out ──

export async function clockIn(user: AuthUser) {
  const employee = await workingEmployee(user);
  const policy = await loadPolicy(user.organizationId);
  const now = new Date();
  const date = localDate(policy.timezone, now);
  if (!WORKING.includes(employee.status as 'ACTIVE') || date < employee.joiningDate) throw forbidden('You can clock in from your joining date.');
  await db.$transaction(async (tx) => {
    await lockEmployee(tx, employee.id);
    const open = await tx.attendanceDay.findFirst({ where: { employeeId: employee.id, openSince: { not: null } }, orderBy: { date: 'desc' } });
    if (open && minutesBetween(open.openSince!, now) < MAX_SHIFT_MINUTES) throw conflict(`You are already clocked in since ${localTime(policy.timezone, open.openSince!)}.`);
    // An older open day stays flagged as "missing clock-out" for a correction; it does not stop a new day.
    const day = await tx.attendanceDay.upsert({
      where: { employeeId_date: { employeeId: employee.id, date } },
      create: { organizationId: user.organizationId, employeeId: employee.id, date, firstIn: now, openSince: now },
      update: { openSince: now },
    });
    if (!day.firstIn) await tx.attendanceDay.update({ where: { id: day.id }, data: { firstIn: now } });
    await tx.attendancePunch.create({ data: { dayId: day.id, at: now, isIn: true } });
  });
  return myAttendance(user, {});
}

export async function clockOut(user: AuthUser) {
  const employee = await workingEmployee(user);
  const policy = await loadPolicy(user.organizationId);
  const now = new Date();
  await db.$transaction(async (tx) => {
    await lockEmployee(tx, employee.id);
    const open = await tx.attendanceDay.findFirst({ where: { employeeId: employee.id, openSince: { not: null } }, orderBy: { date: 'desc' } });
    if (!open) throw conflict('You are not clocked in.');
    const minutes = minutesBetween(open.openSince!, now);
    // Longer than any real shift means the clock-out was forgotten. Do not invent hours.
    if (minutes >= MAX_SHIFT_MINUTES) throw conflict(`Your clock-out on ${isoDate(open.date)} is missing. Request a correction for that day, then clock in again.`);
    await tx.attendanceDay.update({ where: { id: open.id }, data: { openSince: null, lastOut: now, workedMinutes: { increment: minutes } } });
    await tx.attendancePunch.create({ data: { dayId: open.id, at: now, isIn: false } });
  });
  return myAttendance(user, {});
}

// ── Month view ──

interface EmployeeFacts {
  id: string;
  joiningDate: Date;
  lastWorkingDay: Date | null;
  location: string;
}

/** Status and hours for each day in a range, for any number of employees, in four queries. */
export async function daysFor(organizationId: string, employees: EmployeeFacts[], from: Date, to: Date, policy: WorkPolicy, now = new Date()) {
  const ids = employees.map((e) => e.id);
  const today = localDate(policy.timezone, now);
  const [rows, leave, holidays] = await Promise.all([
    db.attendanceDay.findMany({ where: { employeeId: { in: ids }, date: { gte: from, lte: to } } }),
    db.leaveRequest.findMany({ where: { employeeId: { in: ids }, status: 'APPROVED', startDate: { lte: to }, endDate: { gte: from } }, select: { employeeId: true, startDate: true, endDate: true, startHalf: true, endHalf: true, leaveType: { select: { name: true } } } }),
    loadHolidays(organizationId, from, to),
  ]);
  const rowAt = new Map(rows.map((r) => [`${r.employeeId}:${isoDate(r.date)}`, r]));
  const out = new Map<string, ReturnType<typeof build>[]>();
  const build = (e: EmployeeFacts, date: Date) => {
    const key = isoDate(date);
    const row = rowAt.get(`${e.id}:${key}`);
    const onLeave = leave.filter((l) => l.employeeId === e.id).map((l) => ({ fraction: leaveFraction(l, date), name: l.leaveType.name })).find((l) => l.fraction > 0);
    const holiday = holidays.rows.find((h) => isoDate(h.date) === key && (h.location === '' || h.location === e.location));
    // Time on the clock right now counts towards today, so the page shows a running total.
    const live = row?.openSince && key === isoDate(today) ? minutesBetween(row.openSince, now) : 0;
    const status: DayStatus = dayStatus({ date, today, joiningDate: e.joiningDate, lastWorkingDay: e.lastWorkingDay, workedMinutes: row?.workedMinutes ?? 0, open: !!row?.openSince, leave: onLeave?.fraction ?? 0, isHoliday: !!holiday }, policy);
    return {
      date, status,
      firstIn: row?.firstIn ?? null, lastOut: row?.openSince ? null : (row?.lastOut ?? null),
      workedMinutes: (row?.workedMinutes ?? 0) + live,
      regularised: row?.regularised ?? false,
      note: holiday?.name ?? onLeave?.name ?? null,
    };
  };
  for (const e of employees) out.set(e.id, [...eachDay(from, to)].map((d) => build(e, d)));
  return out;
}

const summarise = (days: { status: DayStatus; workedMinutes: number }[]) => {
  const count = (...s: DayStatus[]) => days.filter((d) => s.includes(d.status)).length;
  const worked = days.filter((d) => d.workedMinutes > 0);
  return {
    present: count('PRESENT', 'IN_PROGRESS') + count('HALF_DAY') * 0.5,
    halfDays: count('HALF_DAY'),
    absent: count('ABSENT'),
    onLeave: count('ON_LEAVE') + count('HALF_LEAVE') * 0.5,
    missingOut: count('MISSING_OUT'),
    workedMinutes: days.reduce((n, d) => n + d.workedMinutes, 0),
    averageMinutes: worked.length ? Math.round(worked.reduce((n, d) => n + d.workedMinutes, 0) / worked.length) : null,
  };
};

export const monthQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.').optional() });

function monthRange(month: string | undefined, today: Date) {
  const [y, m] = month ? month.split('-').map(Number) : [today.getUTCFullYear(), today.getUTCMonth() + 1];
  return { month: `${y}-${String(m).padStart(2, '0')}`, from: new Date(Date.UTC(y!, m! - 1, 1)), to: new Date(Date.UTC(y!, m!, 0)) };
}

async function monthFor(organizationId: string, employee: EmployeeFacts, month: string | undefined, policy: WorkPolicy) {
  const today = localDate(policy.timezone);
  const range = monthRange(month, today);
  const days = (await daysFor(organizationId, [employee], range.from, range.to, policy)).get(employee.id)!;
  return { month: range.month, days, summary: summarise(days.filter((d) => d.date <= today)) };
}

/** The "My attendance" page: today's state, the chosen month, and anything that needs correcting. */
export async function myAttendance(user: AuthUser, q: z.infer<typeof monthQuery>) {
  const policy = await loadPolicy(user.organizationId);
  const today = localDate(policy.timezone);
  const approvable = await approvableEmployeeIds(user, 'attendance:manage');
  const base = { policy, today, canApprove: approvable === 'ALL' || approvable.length > 0, canManage: can(user.systemRole, 'attendance:manage') };
  if (!user.employeeId) return { ...base, linked: false as const };
  const employee = await workingEmployee(user);
  const [month, open, corrections] = await Promise.all([
    monthFor(user.organizationId, employee, q.month, policy),
    db.attendanceDay.findFirst({ where: { employeeId: employee.id, openSince: { not: null } }, orderBy: { date: 'desc' } }),
    db.attendanceRegularisation.findMany({ where: { employeeId: employee.id }, orderBy: { createdAt: 'desc' }, take: 20, include: regInclude }),
  ]);
  const stale = !!open && minutesBetween(open.openSince!, new Date()) >= MAX_SHIFT_MINUTES;
  const todayRow = month.days.find((d) => isoDate(d.date) === isoDate(today));
  return {
    ...base, linked: true as const,
    canClock: WORKING.includes(employee.status as 'ACTIVE') && today >= employee.joiningDate,
    clock: {
      // "Clocked in" only while the open session is plausible; a forgotten one is shown as a problem instead.
      clockedIn: !!open && !stale,
      since: open && !stale ? open.openSince : null,
      missingOutOn: stale ? open!.date : null,
      workedMinutesToday: todayRow?.workedMinutes ?? 0,
      status: todayRow?.status ?? null,
    },
    ...month,
    corrections: corrections.map((c) => presentReg(c, user, policy, false)),
  };
}

/** Another employee's month, for their managers and people operations. */
export async function employeeAttendance(user: AuthUser, employeeId: string, q: z.infer<typeof monthQuery>) {
  const own = user.employeeId === employeeId;
  if (!own && !can(user.systemRole, 'attendance:manage') && !(user.employeeId && (await reportingLineIds(user.employeeId)).includes(employeeId))) throw notFound('Employee');
  const employee = await db.employee.findFirst({ where: { id: employeeId, organizationId: user.organizationId }, select: { id: true, fullName: true, joiningDate: true, lastWorkingDay: true, location: true } });
  if (!employee) throw notFound('Employee');
  const policy = await loadPolicy(user.organizationId);
  return { employee: { id: employee.id, name: employee.fullName }, policy, ...(await monthFor(user.organizationId, employee, q.month, policy)) };
}

export const teamQuery = z.object({ date: z.iso.date().optional(), q: z.string().trim().max(80).optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50) });

/** Everyone the user manages (or the whole organisation for people operations) on one day. */
export async function teamDay(user: AuthUser, q: z.infer<typeof teamQuery>) {
  const ids = await approvableEmployeeIds(user, 'attendance:manage');
  if (ids !== 'ALL' && !ids.length) throw forbidden();
  const policy = await loadPolicy(user.organizationId);
  const today = localDate(policy.timezone);
  const date = q.date ? parseDate(q.date) : today;
  if (date > today) throw fieldError('date', 'Choose today or an earlier date.');
  const where: Prisma.EmployeeWhereInput = {
    organizationId: user.organizationId, joiningDate: { lte: date },
    OR: [{ lastWorkingDay: null }, { lastWorkingDay: { gte: date } }],
    status: { not: 'PRE_JOINING' },
    ...(ids === 'ALL' ? {} : { id: { in: ids } }),
    ...(q.q ? { fullName: { contains: q.q, mode: 'insensitive' } } : {}),
  };
  const [total, employees, everyone] = await Promise.all([
    db.employee.count({ where }),
    db.employee.findMany({ where, select: { id: true, fullName: true, jobTitle: true, joiningDate: true, lastWorkingDay: true, location: true, department: { select: { name: true } } }, orderBy: { fullName: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    // Headline counts cover the whole team, not just this page.
    db.employee.findMany({ where: { ...where, fullName: undefined }, select: { id: true, joiningDate: true, lastWorkingDay: true, location: true } }),
  ]);
  const all = await daysFor(user.organizationId, everyone, date, date, policy);
  const statuses = [...all.values()].map((d) => d[0]!.status);
  const count = (...s: DayStatus[]) => statuses.filter((x) => s.includes(x)).length;
  return {
    date, isToday: date.getTime() === today.getTime(), total, page: q.page, pageSize: q.pageSize, policy,
    counts: { in: count('PRESENT', 'IN_PROGRESS', 'HALF_DAY'), notIn: count('NOT_CLOCKED_IN', 'ABSENT'), onLeave: count('ON_LEAVE', 'HALF_LEAVE'), missingOut: count('MISSING_OUT'), off: count('HOLIDAY', 'WEEKEND') },
    items: employees.map((e) => ({ employee: { id: e.id, name: e.fullName, jobTitle: e.jobTitle, department: e.department?.name ?? null, location: e.location }, ...all.get(e.id)![0]! })),
  };
}

// ── Corrections ──

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter a time as HH:MM.');
export const correctionInput = z.object({ date: z.iso.date('Enter a date.'), clockIn: time, clockOut: time, reason: z.string().trim().min(5, 'Say what happened.').max(300) });

const regInclude = { employee: { select: { id: true, fullName: true, jobTitle: true, department: { select: { name: true } } } }, decidedBy: { select: { name: true } } } as const;
type RegRow = Prisma.AttendanceRegularisationGetPayload<{ include: typeof regInclude }>;

function presentReg(r: RegRow, user: AuthUser, policy: WorkPolicy, canDecide: boolean) {
  const own = r.employeeId === user.employeeId;
  return {
    id: r.id, date: r.date, clockIn: localTime(policy.timezone, r.clockIn), clockOut: localTime(policy.timezone, r.clockOut), minutes: minutesBetween(r.clockIn, r.clockOut),
    reason: r.reason, status: r.status, decidedBy: r.decidedBy?.name ?? null, decidedAt: r.decidedAt, decisionNote: r.decisionNote, createdAt: r.createdAt, isDemo: r.isDemo,
    employee: { id: r.employee.id, name: r.employee.fullName, jobTitle: r.employee.jobTitle, department: r.employee.department?.name ?? null },
    can: { decide: r.status === 'PENDING' && canDecide && !own, cancel: r.status === 'PENDING' && own },
  };
}

export async function requestCorrection(user: AuthUser, input: z.infer<typeof correctionInput>) {
  const employee = await workingEmployee(user);
  const policy = await loadPolicy(user.organizationId);
  const today = localDate(policy.timezone);
  const date = parseDate(input.date);
  if (date > today) throw fieldError('date', 'Choose today or an earlier date.');
  if (date < addDays(today, -30)) throw fieldError('date', 'Corrections can be requested for the last 30 days. Ask People Operations for anything older.');
  if (date < employee.joiningDate || (employee.lastWorkingDay && date > employee.lastWorkingDay)) throw fieldError('date', 'You were not employed on this date.');
  const clockInAt = zonedTime(policy.timezone, date, input.clockIn);
  let clockOutAt = zonedTime(policy.timezone, date, input.clockOut);
  // An earlier clock-out time means the shift ran past midnight.
  if (clockOutAt <= clockInAt) clockOutAt = new Date(clockOutAt.getTime() + 86_400_000);
  if (minutesBetween(clockInAt, clockOutAt) > MAX_SHIFT_MINUTES) throw fieldError('clockOut', 'That is longer than 16 hours. Check the times.');
  if (clockOutAt > new Date()) throw fieldError('clockOut', 'The clock-out time is in the future.');
  if (await db.attendanceRegularisation.findFirst({ where: { employeeId: employee.id, date, status: 'PENDING' } })) throw fieldError('date', 'A correction for this date is already waiting for a decision.');

  const row = await db.$transaction(async (tx) => {
    const created = await tx.attendanceRegularisation.create({ data: { organizationId: user.organizationId, employeeId: employee.id, date, clockIn: clockInAt, clockOut: clockOutAt, reason: input.reason }, include: regInclude });
    await audit(user, { action: 'attendance.correction_requested', entityType: 'AttendanceRegularisation', entityId: created.id, employeeId: employee.id, summary: `${employee.fullName} requested an attendance correction for ${input.date}` }, tx);
    return created;
  });
  await notifyApprovers(user.organizationId, employee.id, { type: 'ATTENDANCE_CORRECTION', title: `${employee.fullName} requested an attendance correction`, body: `${input.date}: ${input.clockIn} to ${input.clockOut}.`, link: '/attendance?tab=corrections' });
  return presentReg(row, user, policy, false);
}

export const correctionDecision = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(300).optional() });

export async function decideCorrection(user: AuthUser, id: string, input: z.infer<typeof correctionDecision>) {
  const found = await db.attendanceRegularisation.findFirst({ where: { id, organizationId: user.organizationId }, select: { employeeId: true } });
  if (!found) throw notFound('Correction');
  await assertCanDecide(user, found.employeeId, 'attendance:manage', 'Correction');
  if (input.decision === 'REJECT' && (input.note?.length ?? 0) < 5) throw fieldError('note', 'Say why, so the employee knows what to change.');
  const policy = await loadPolicy(user.organizationId);

  const updated = await db.$transaction(async (tx) => {
    await lockEmployee(tx, found.employeeId);
    const r = await tx.attendanceRegularisation.findUniqueOrThrow({ where: { id } });
    if (r.status !== 'PENDING') throw conflict(`This correction was already ${r.status.toLowerCase()}.`);
    if (input.decision === 'APPROVE') {
      const minutes = minutesBetween(r.clockIn, r.clockOut);
      // The corrected times replace the day's totals. The original clock events are kept and new ones are marked as a correction.
      const day = await tx.attendanceDay.upsert({
        where: { employeeId_date: { employeeId: r.employeeId, date: r.date } },
        create: { organizationId: user.organizationId, employeeId: r.employeeId, date: r.date, firstIn: r.clockIn, lastOut: r.clockOut, workedMinutes: minutes, regularised: true },
        update: { firstIn: r.clockIn, lastOut: r.clockOut, workedMinutes: minutes, openSince: null, regularised: true },
      });
      await tx.attendancePunch.createMany({ data: [{ dayId: day.id, at: r.clockIn, isIn: true, source: 'CORRECTION' }, { dayId: day.id, at: r.clockOut, isIn: false, source: 'CORRECTION' }] });
    }
    const row = await tx.attendanceRegularisation.update({ where: { id }, data: { status: input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', decidedById: user.id, decidedAt: new Date(), decisionNote: input.note || null }, include: regInclude });
    await audit(user, { action: input.decision === 'APPROVE' ? 'attendance.correction_approved' : 'attendance.correction_rejected', entityType: 'AttendanceRegularisation', entityId: id, employeeId: r.employeeId, summary: `${input.decision === 'APPROVE' ? 'Approved' : 'Rejected'} ${row.employee.fullName}'s attendance correction for ${isoDate(r.date)}` }, tx);
    const recipient = await tx.user.findFirst({ where: { employeeId: r.employeeId, isActive: true }, select: { id: true } });
    await notify(user.organizationId, [recipient ? { userId: recipient.id, type: 'ATTENDANCE_CORRECTION', title: `Attendance correction ${input.decision === 'APPROVE' ? 'approved' : 'not approved'}`, body: `${isoDate(r.date)}.${input.note ? ` ${user.name}: ${input.note}` : ''}`, link: '/attendance' } : null], tx);
    return row;
  });
  return presentReg(updated, user, policy, true);
}

export async function cancelCorrection(user: AuthUser, id: string) {
  const r = await db.attendanceRegularisation.findFirst({ where: { id, organizationId: user.organizationId, employeeId: user.employeeId ?? '-' } });
  if (!r) throw notFound('Correction');
  const done = await db.attendanceRegularisation.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'CANCELLED' } });
  if (!done.count) throw conflict(`This correction was already ${r.status.toLowerCase()}.`);
}

export const correctionsQuery = z.object({ status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']).default('PENDING'), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) });

/** Corrections the user may decide, with what the system recorded for that day alongside. */
export async function listCorrections(user: AuthUser, q: z.infer<typeof correctionsQuery>) {
  const ids = await approvableEmployeeIds(user, 'attendance:manage');
  const where: Prisma.AttendanceRegularisationWhereInput = {
    organizationId: user.organizationId, status: q.status,
    ...(ids === 'ALL' ? {} : { employeeId: { in: ids } }),
    ...(user.employeeId ? { NOT: { employeeId: user.employeeId } } : {}),
  };
  const policy = await loadPolicy(user.organizationId);
  const [total, rows] = await Promise.all([
    db.attendanceRegularisation.count({ where }),
    db.attendanceRegularisation.findMany({ where, include: regInclude, orderBy: [{ createdAt: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
  ]);
  const recorded = await db.attendanceDay.findMany({ where: { OR: rows.map((r) => ({ employeeId: r.employeeId, date: r.date })) }, select: { employeeId: true, date: true, firstIn: true, lastOut: true, openSince: true, workedMinutes: true } });
  return {
    total, page: q.page, pageSize: q.pageSize,
    items: rows.map((r) => {
      const day = recorded.find((d) => d.employeeId === r.employeeId && d.date.getTime() === r.date.getTime());
      return { ...presentReg(r, user, policy, true), recorded: day ? { clockIn: day.firstIn ? localTime(policy.timezone, day.firstIn) : null, clockOut: day.openSince || !day.lastOut ? null : localTime(policy.timezone, day.lastOut), minutes: day.workedMinutes } : null };
    }),
  };
}
