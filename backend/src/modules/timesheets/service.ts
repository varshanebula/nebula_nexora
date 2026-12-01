import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { addDays } from '../../shared/dates.js';
import { db } from '../../shared/db.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { localDate } from '../../shared/tz.js';
import { notify } from '../notifications/service.js';
import { allocationTotals } from '../projects/service.js';
import { eachDay, expectedMinutes, isoDate, leaveFraction, parseDate, weekStartOf, type WorkPolicy } from '../time/calc.js';
import { approvableEmployeeIds, assertCanDecide, loadHolidays, loadPolicy, notifyApprovers } from '../time/policy.js';

/**
 * Timesheets and utilisation.
 *
 * One timesheet per employee per week (Monday to Sunday). Time is logged
 * against projects the person is planned on, or projects open to everyone.
 * A submitted week is decided by someone else; an approved week is locked.
 * Utilisation compares logged time with the time the person was actually
 * available: working days, less holidays and approved leave.
 */

const fieldError = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });
const WORKING: ('ACTIVE' | 'ON_NOTICE')[] = ['ACTIVE', 'ON_NOTICE'];
const MAX_DAY_MINUTES = 16 * 60;
const EDIT_WINDOW_DAYS = 62;
type Tx = Prisma.TransactionClient;
const lockEmployee = (tx: Tx, employeeId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`timesheet:${employeeId}`}))`;

interface EmployeeFacts {
  id: string;
  joiningDate: Date;
  lastWorkingDay: Date | null;
  location: string;
}

/** Minutes each employee is expected to work on each day of a range: the denominator for everything here. */
export async function dailyCapacity(organizationId: string, employees: EmployeeFacts[], from: Date, to: Date, policy: WorkPolicy) {
  const [holidays, leave] = await Promise.all([
    loadHolidays(organizationId, from, to),
    employees.length ? db.leaveRequest.findMany({ where: { employeeId: { in: employees.map((e) => e.id) }, status: 'APPROVED', startDate: { lte: to }, endDate: { gte: from } }, select: { employeeId: true, startDate: true, endDate: true, startHalf: true, endHalf: true } }) : [],
  ]);
  const out = new Map<string, Map<string, { expected: number; leave: number; holiday: string | null }>>();
  for (const e of employees) {
    const mine = leave.filter((l) => l.employeeId === e.id);
    const set = holidays.forLocation(e.location);
    const days = new Map<string, { expected: number; leave: number; holiday: string | null }>();
    for (const d of eachDay(from, to)) {
      const fraction = mine.reduce((n, l) => Math.max(n, leaveFraction(l, d)), 0);
      const key = isoDate(d);
      days.set(key, { expected: expectedMinutes(d, { ...e, leave: fraction }, policy, set), leave: fraction, holiday: set.has(key) ? (holidays.rows.find((h) => isoDate(h.date) === key && (h.location === '' || h.location === e.location))?.name ?? null) : null });
    }
    out.set(e.id, days);
  }
  return out;
}

const employeeFacts = { id: true, fullName: true, jobTitle: true, status: true, joiningDate: true, lastWorkingDay: true, location: true, department: { select: { name: true } } } as const;

async function ownEmployee(user: AuthUser) {
  if (!user.employeeId) throw forbidden('Your login is not linked to an employee record, so it has no timesheet.');
  return db.employee.findUniqueOrThrow({ where: { id: user.employeeId }, select: employeeFacts });
}

const weekParam = z.iso.date('Enter a date.');
const normaliseWeek = (value: string | undefined, today: Date) => weekStartOf(value ? parseDate(value) : today);

/** Projects a person may log time on during a week: ones they are planned on, and ones open to all. */
async function loggableProjects(organizationId: string, employeeId: string, weekStart: Date, weekEnd: Date) {
  const rows = await db.project.findMany({
    where: {
      organizationId, status: 'ACTIVE', startDate: { lte: weekEnd }, AND: [{ OR: [{ endDate: null }, { endDate: { gte: weekStart } }] }],
      OR: [{ openToAll: true }, { allocations: { some: { employeeId, startDate: { lte: weekEnd }, OR: [{ endDate: null }, { endDate: { gte: weekStart } }] } } }],
    },
    select: { id: true, code: true, name: true, client: true, billable: true, openToAll: true, startDate: true, endDate: true, allocations: { where: { employeeId }, select: { startDate: true, endDate: true, percent: true } } },
    orderBy: [{ openToAll: 'asc' }, { name: 'asc' }],
  });
  return rows.map((p) => ({
    ...p,
    /** Whether time can be logged on this project on a given date. */
    allows: (date: Date) => date >= p.startDate && (!p.endDate || date <= p.endDate) && (p.openToAll || p.allocations.some((a) => a.startDate <= date && (!a.endDate || a.endDate >= date))),
  }));
}

const sheetInclude = { entries: { include: { project: { select: { id: true, code: true, name: true, client: true } } }, orderBy: [{ date: 'asc' as const }] }, decidedBy: { select: { name: true } } };

/** One week for one employee: the calendar, what can be logged, what has been, and what they may do. */
async function weekFor(user: AuthUser, employee: Awaited<ReturnType<typeof ownEmployee>>, weekStart: Date) {
  const policy = await loadPolicy(user.organizationId);
  const today = localDate(policy.timezone);
  const weekEnd = addDays(weekStart, 6);
  const own = user.employeeId === employee.id;
  const [capacity, projects, sheet, attendance] = await Promise.all([
    dailyCapacity(user.organizationId, [employee], weekStart, weekEnd, policy),
    loggableProjects(user.organizationId, employee.id, weekStart, weekEnd),
    db.timesheet.findUnique({ where: { employeeId_weekStart: { employeeId: employee.id, weekStart } }, include: sheetInclude }),
    db.attendanceDay.findMany({ where: { employeeId: employee.id, date: { gte: weekStart, lte: weekEnd } }, select: { date: true, workedMinutes: true } }),
  ]);
  const cap = capacity.get(employee.id)!;
  const days = [...eachDay(weekStart, weekEnd)].map((d) => {
    const c = cap.get(isoDate(d))!;
    const employed = d >= employee.joiningDate && (!employee.lastWorkingDay || d <= employee.lastWorkingDay);
    return {
      date: d, expectedMinutes: c.expected, leave: c.leave, holiday: c.holiday,
      // What the clock recorded, shown beside what was logged. Informational: the two are not forced to match.
      attendanceMinutes: attendance.find((a) => a.date.getTime() === d.getTime())?.workedMinutes ?? 0,
      loggable: employed && d <= today,
    };
  });
  const status = sheet?.status ?? 'DRAFT';
  const editableStatus = status === 'DRAFT' || status === 'REJECTED';
  const inWindow = weekStart <= today && weekStart >= addDays(today, -EDIT_WINDOW_DAYS);
  const entries = sheet?.entries ?? [];
  // Projects with time already logged stay visible even if the allocation has since ended.
  const listed = [...projects.map((p) => ({ id: p.id, code: p.code, name: p.name, client: p.client, billable: p.billable, openToAll: p.openToAll, dates: days.filter((d) => p.allows(d.date)).map((d) => isoDate(d.date)) }))];
  for (const e of entries) if (!listed.some((p) => p.id === e.projectId)) listed.push({ id: e.project.id, code: e.project.code, name: e.project.name, client: e.project.client, billable: e.billable, openToAll: false, dates: [] });
  return {
    id: sheet?.id ?? null,
    employee: { id: employee.id, name: employee.fullName, jobTitle: employee.jobTitle, department: employee.department?.name ?? null },
    weekStart, weekEnd, today, status, policy,
    days, projects: listed,
    entries: entries.map((e) => ({ projectId: e.projectId, date: e.date, minutes: e.minutes, note: e.note, billable: e.billable })),
    totalMinutes: sheet?.totalMinutes ?? 0, billableMinutes: sheet?.billableMinutes ?? 0,
    expectedMinutes: days.reduce((n, d) => n + d.expectedMinutes, 0),
    submittedAt: sheet?.submittedAt ?? null, decidedBy: sheet?.decidedBy?.name ?? null, decidedAt: sheet?.decidedAt ?? null, decisionNote: sheet?.decisionNote ?? null,
    can: {
      edit: own && editableStatus && inWindow && WORKING.includes(employee.status as 'ACTIVE'),
      submit: own && editableStatus && inWindow && entries.length > 0,
      recall: own && status === 'SUBMITTED',
      decide: !own && status === 'SUBMITTED',
      reopen: !own && status === 'APPROVED' && can(user.systemRole, 'timesheets:manage'),
    },
  };
}

export const weekQuery = z.object({ week: weekParam.optional() });

export async function myWeek(user: AuthUser, q: z.infer<typeof weekQuery>) {
  const employee = await ownEmployee(user);
  const today = localDate((await loadPolicy(user.organizationId)).timezone);
  return weekFor(user, employee, normaliseWeek(q.week, today));
}

/** Flags for the page chrome, and the last eight weeks at a glance so a missed week is obvious. */
export async function myOverview(user: AuthUser) {
  const policy = await loadPolicy(user.organizationId);
  const today = localDate(policy.timezone);
  const approvable = await approvableEmployeeIds(user, 'timesheets:manage');
  const base = { today, canApprove: approvable === 'ALL' || approvable.length > 0, canManage: can(user.systemRole, 'timesheets:manage'), canManageProjects: can(user.systemRole, 'projects:manage') };
  if (!user.employeeId) return { ...base, linked: false as const, weeks: [] };
  const employee = await ownEmployee(user);
  const thisWeek = weekStartOf(today);
  const first = addDays(thisWeek, -7 * 7);
  const [capacity, sheets] = await Promise.all([
    dailyCapacity(user.organizationId, [employee], first, addDays(thisWeek, 6), policy),
    db.timesheet.findMany({ where: { employeeId: employee.id, weekStart: { gte: first } }, select: { weekStart: true, status: true, totalMinutes: true } }),
  ]);
  const cap = capacity.get(employee.id)!;
  const weeks = [];
  for (let w = thisWeek; w >= first; w = addDays(w, -7)) {
    const expected = [...eachDay(w, addDays(w, 6))].reduce((n, d) => n + cap.get(isoDate(d))!.expected, 0);
    const sheet = sheets.find((s) => s.weekStart.getTime() === w.getTime());
    weeks.push({ weekStart: w, status: sheet?.status ?? null, totalMinutes: sheet?.totalMinutes ?? 0, expectedMinutes: expected, isCurrent: w.getTime() === thisWeek.getTime() });
  }
  return { ...base, linked: true as const, weeks: weeks.filter((w) => w.expectedMinutes > 0 || w.status) };
}

export const saveInput = z.object({
  weekStart: weekParam,
  entries: z.array(z.object({
    projectId: z.string().min(1),
    date: weekParam,
    minutes: z.number().int().min(15, 'Log at least 15 minutes.').max(MAX_DAY_MINUTES).multipleOf(15, 'Use quarter hours.'),
    note: z.string().trim().max(200).nullish().transform((v) => v || null),
  })).max(200),
});

/** Replaces the whole week in one transaction, so a half-saved week cannot exist. */
export async function saveWeek(user: AuthUser, input: z.infer<typeof saveInput>) {
  const employee = await ownEmployee(user);
  if (!WORKING.includes(employee.status as 'ACTIVE')) throw forbidden('Time can be logged once you have joined.');
  const policy = await loadPolicy(user.organizationId);
  const today = localDate(policy.timezone);
  const weekStart = parseDate(input.weekStart);
  if (weekStartOf(weekStart).getTime() !== weekStart.getTime()) throw badRequest('A timesheet week starts on a Monday.');
  if (weekStart > today) throw badRequest('This week has not started yet.');
  if (weekStart < addDays(today, -EDIT_WINDOW_DAYS)) throw badRequest('This week is too old to change. Ask People Operations.');
  const weekEnd = addDays(weekStart, 6);
  const projects = await loggableProjects(user.organizationId, employee.id, weekStart, weekEnd);

  const seen = new Set<string>();
  const perDay = new Map<string, number>();
  const rows = input.entries.map((e, i) => {
    const date = parseDate(e.date);
    const at = `entries.${i}`;
    if (date < weekStart || date > weekEnd) throw fieldError(at, `${e.date} is not in this week.`);
    if (date > today) throw fieldError(at, 'Time cannot be logged for a day that has not happened yet.');
    if (date < employee.joiningDate || (employee.lastWorkingDay && date > employee.lastWorkingDay)) throw fieldError(at, `You were not employed on ${e.date}.`);
    const project = projects.find((p) => p.id === e.projectId);
    if (!project) throw fieldError(at, 'You are not planned on this project this week.');
    if (!project.allows(date)) throw fieldError(at, `You are not planned on ${project.name} on ${e.date}.`);
    const key = `${e.projectId}:${e.date}`;
    if (seen.has(key)) throw fieldError(at, `${project.name} appears twice on ${e.date}.`);
    seen.add(key);
    perDay.set(e.date, (perDay.get(e.date) ?? 0) + e.minutes);
    if (perDay.get(e.date)! > MAX_DAY_MINUTES) throw fieldError(at, `More than 16 hours are logged on ${e.date}.`);
    return { projectId: e.projectId, date, minutes: e.minutes, note: e.note, billable: project.billable };
  });

  await db.$transaction(async (tx) => {
    await lockEmployee(tx, employee.id);
    const sheet = await tx.timesheet.upsert({ where: { employeeId_weekStart: { employeeId: employee.id, weekStart } }, create: { organizationId: user.organizationId, employeeId: employee.id, weekStart }, update: {} });
    if (sheet.status === 'SUBMITTED') throw conflict('This week is waiting for approval. Recall it to make changes.');
    if (sheet.status === 'APPROVED') throw conflict('This week is approved and locked.');
    await tx.timesheetEntry.deleteMany({ where: { timesheetId: sheet.id } });
    if (rows.length) await tx.timesheetEntry.createMany({ data: rows.map((r) => ({ ...r, timesheetId: sheet.id })) });
    await tx.timesheet.update({ where: { id: sheet.id }, data: { totalMinutes: rows.reduce((n, r) => n + r.minutes, 0), billableMinutes: rows.filter((r) => r.billable).reduce((n, r) => n + r.minutes, 0) } });
  });
  return weekFor(user, employee, weekStart);
}

const ownSheet = async (user: AuthUser, weekStart: Date) => {
  const employee = await ownEmployee(user);
  const sheet = await db.timesheet.findUnique({ where: { employeeId_weekStart: { employeeId: employee.id, weekStart } }, include: { _count: { select: { entries: true } } } });
  return { employee, sheet };
};
const weekLabel = (weekStart: Date) => `week of ${isoDate(weekStart)}`;

export async function submitWeek(user: AuthUser, week: string) {
  const weekStart = parseDate(week);
  const { employee, sheet } = await ownSheet(user, weekStart);
  if (!sheet || sheet._count.entries === 0) throw conflict('Log some time before submitting this week.');
  const done = await db.timesheet.updateMany({ where: { id: sheet.id, status: { in: ['DRAFT', 'REJECTED'] } }, data: { status: 'SUBMITTED', submittedAt: new Date(), decidedById: null, decidedAt: null, decisionNote: null } });
  if (!done.count) throw conflict(`This week is already ${sheet.status.toLowerCase()}.`);
  await audit(user, { action: 'timesheet.submitted', entityType: 'Timesheet', entityId: sheet.id, employeeId: employee.id, summary: `${employee.fullName} submitted their timesheet for the ${weekLabel(weekStart)}` });
  await notifyApprovers(user.organizationId, employee.id, { type: 'TIMESHEET_SUBMITTED', title: `${employee.fullName} submitted a timesheet`, body: `${Math.round((sheet.totalMinutes / 60) * 10) / 10} hours for the ${weekLabel(weekStart)}.`, link: '/timesheets?tab=approvals' });
  return weekFor(user, employee, weekStart);
}

export async function recallWeek(user: AuthUser, week: string) {
  const weekStart = parseDate(week);
  const { employee, sheet } = await ownSheet(user, weekStart);
  if (!sheet) throw notFound('Timesheet');
  const done = await db.timesheet.updateMany({ where: { id: sheet.id, status: 'SUBMITTED' }, data: { status: 'DRAFT', submittedAt: null } });
  if (!done.count) throw conflict(sheet.status === 'APPROVED' ? 'This week is approved and locked.' : 'This week has not been submitted.');
  await audit(user, { action: 'timesheet.recalled', entityType: 'Timesheet', entityId: sheet.id, employeeId: employee.id, summary: `${employee.fullName} recalled their timesheet for the ${weekLabel(weekStart)}` });
  return weekFor(user, employee, weekStart);
}

// ── Deciding ──

async function sheetToDecide(user: AuthUser, id: string) {
  const sheet = await db.timesheet.findFirst({ where: { id, organizationId: user.organizationId }, include: { employee: { select: employeeFacts } } });
  if (!sheet) throw notFound('Timesheet');
  await assertCanDecide(user, sheet.employeeId, 'timesheets:manage', 'Timesheet');
  return sheet;
}

/** A submitted (or decided) week, for whoever may decide it. */
export async function getSheet(user: AuthUser, id: string) {
  const sheet = await sheetToDecide(user, id);
  return weekFor(user, sheet.employee, sheet.weekStart);
}

export const decisionInput = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(500).optional() });

export async function decideSheet(user: AuthUser, id: string, input: z.infer<typeof decisionInput>) {
  const sheet = await sheetToDecide(user, id);
  if (input.decision === 'REJECT' && (input.note?.length ?? 0) < 5) throw fieldError('note', 'Say what needs changing.');
  const status = input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
  // The status condition makes a second decision lose instead of overwriting the first.
  const done = await db.timesheet.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status, decidedById: user.id, decidedAt: new Date(), decisionNote: input.note || null } });
  if (!done.count) throw conflict(`This timesheet is ${sheet.status === 'DRAFT' ? 'no longer submitted' : `already ${sheet.status.toLowerCase()}`}.`);
  await audit(user, { action: `timesheet.${status.toLowerCase()}`, entityType: 'Timesheet', entityId: id, employeeId: sheet.employeeId, summary: `${input.decision === 'APPROVE' ? 'Approved' : 'Sent back'} ${sheet.employee.fullName}'s timesheet for the ${weekLabel(sheet.weekStart)}` });
  const recipient = await db.user.findFirst({ where: { employeeId: sheet.employeeId, isActive: true }, select: { id: true } });
  await notify(user.organizationId, [recipient ? { userId: recipient.id, type: 'TIMESHEET_DECIDED', title: `Timesheet ${input.decision === 'APPROVE' ? 'approved' : 'sent back'}`, body: `The ${weekLabel(sheet.weekStart)}.${input.note ? ` ${user.name}: ${input.note}` : ''}`, link: `/timesheets?week=${isoDate(sheet.weekStart)}` } : null]);
  return weekFor(user, sheet.employee, sheet.weekStart);
}

/** Unlocks an approved week so it can be corrected. People operations only, always with a reason. */
export async function reopenSheet(user: AuthUser, id: string, reason: string) {
  const sheet = await sheetToDecide(user, id);
  const done = await db.timesheet.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'DRAFT', decisionNote: `Reopened: ${reason}`, decidedById: user.id, decidedAt: new Date() } });
  if (!done.count) throw conflict('Only an approved timesheet can be reopened.');
  await audit(user, { action: 'timesheet.reopened', entityType: 'Timesheet', entityId: id, employeeId: sheet.employeeId, summary: `Reopened ${sheet.employee.fullName}'s timesheet for the ${weekLabel(sheet.weekStart)}`, metadata: { reason } });
  const recipient = await db.user.findFirst({ where: { employeeId: sheet.employeeId, isActive: true }, select: { id: true } });
  await notify(user.organizationId, [recipient ? { userId: recipient.id, type: 'TIMESHEET_DECIDED', title: 'Timesheet reopened', body: `The ${weekLabel(sheet.weekStart)}. ${user.name}: ${reason}`, link: `/timesheets?week=${isoDate(sheet.weekStart)}` } : null]);
  return weekFor(user, sheet.employee, sheet.weekStart);
}

export const approvalsQuery = z.object({ status: z.enum(['SUBMITTED', 'APPROVED', 'REJECTED']).default('SUBMITTED'), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) });

export async function listApprovals(user: AuthUser, q: z.infer<typeof approvalsQuery>) {
  const ids = await approvableEmployeeIds(user, 'timesheets:manage');
  const where: Prisma.TimesheetWhereInput = {
    organizationId: user.organizationId, status: q.status,
    ...(ids === 'ALL' ? {} : { employeeId: { in: ids } }),
    ...(user.employeeId ? { NOT: { employeeId: user.employeeId } } : {}),
  };
  const policy = await loadPolicy(user.organizationId);
  const [total, rows] = await Promise.all([
    db.timesheet.count({ where }),
    db.timesheet.findMany({
      where, orderBy: [{ weekStart: q.status === 'SUBMITTED' ? 'asc' : 'desc' }, { submittedAt: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
      include: { employee: { select: employeeFacts }, decidedBy: { select: { name: true } }, entries: { select: { minutes: true, billable: true, date: true, project: { select: { id: true, name: true, code: true } } } } },
    }),
  ]);
  const items = await Promise.all(rows.map(async (s) => {
    const weekEnd = addDays(s.weekStart, 6);
    const [capacity, attendance] = await Promise.all([
      dailyCapacity(user.organizationId, [s.employee], s.weekStart, weekEnd, policy),
      db.attendanceDay.aggregate({ where: { employeeId: s.employeeId, date: { gte: s.weekStart, lte: weekEnd } }, _sum: { workedMinutes: true } }),
    ]);
    const byProject = new Map<string, { id: string; name: string; code: string; minutes: number; billable: boolean }>();
    for (const e of s.entries) {
      const row = byProject.get(e.project.id) ?? { ...e.project, minutes: 0, billable: e.billable };
      row.minutes += e.minutes;
      byProject.set(e.project.id, row);
    }
    return {
      id: s.id, weekStart: s.weekStart, weekEnd, status: s.status, totalMinutes: s.totalMinutes, billableMinutes: s.billableMinutes, submittedAt: s.submittedAt,
      decidedBy: s.decidedBy?.name ?? null, decisionNote: s.decisionNote, isDemo: s.isDemo,
      employee: { id: s.employee.id, name: s.employee.fullName, jobTitle: s.employee.jobTitle, department: s.employee.department?.name ?? null },
      expectedMinutes: [...capacity.get(s.employeeId)!.values()].reduce((n, d) => n + d.expected, 0),
      attendanceMinutes: attendance._sum.workedMinutes ?? 0,
      projects: [...byProject.values()].sort((a, b) => b.minutes - a.minutes),
      can: { decide: s.status === 'SUBMITTED', reopen: s.status === 'APPROVED' && can(user.systemRole, 'timesheets:manage') },
    };
  }));
  return { items, total, page: q.page, pageSize: q.pageSize };
}

// ── Utilisation ──

export const utilisationQuery = z.object({ from: weekParam.optional(), to: weekParam.optional(), departmentId: z.string().optional() });

/**
 * Logged and billable time against available time, per person, for a period.
 * Only submitted and approved timesheets count; drafts are reported separately
 * so an unsubmitted week reads as "not submitted", not as idle time.
 */
export async function utilisation(user: AuthUser, q: z.infer<typeof utilisationQuery>) {
  const ids = await approvableEmployeeIds(user, 'timesheets:manage');
  if (ids !== 'ALL' && !ids.length) throw forbidden();
  const policy = await loadPolicy(user.organizationId);
  const today = localDate(policy.timezone);
  // Default: the last four complete weeks.
  const lastSunday = addDays(weekStartOf(today), -1);
  const to = q.to ? parseDate(q.to) : lastSunday;
  const from = q.from ? parseDate(q.from) : addDays(to, -27);
  if (to < from || to.getTime() - from.getTime() > 186 * 86_400_000) throw badRequest('Choose a period of up to six months.');
  if (from > today) throw badRequest('Choose a period that has started.');
  const until = to > today ? today : to;

  const employees = await db.employee.findMany({
    where: {
      organizationId: user.organizationId, joiningDate: { lte: until }, status: { not: 'PRE_JOINING' },
      OR: [{ lastWorkingDay: null }, { lastWorkingDay: { gte: from } }],
      ...(ids === 'ALL' ? {} : { id: { in: ids } }),
      ...(q.departmentId ? { departmentId: q.departmentId } : {}),
    },
    select: employeeFacts, orderBy: { fullName: 'asc' }, take: 1000,
  });
  const employeeIds = employees.map((e) => e.id);
  const [capacity, logged, allocated, departments] = await Promise.all([
    dailyCapacity(user.organizationId, employees, from, until, policy),
    employeeIds.length
      ? db.$queryRaw<{ employeeId: string; projectId: string; status: string; billable: boolean; minutes: number }[]>`
          SELECT t."employeeId", e."projectId", t.status::text AS status, e.billable, SUM(e.minutes)::int AS minutes
          FROM "TimesheetEntry" e JOIN "Timesheet" t ON t.id = e."timesheetId"
          WHERE t."organizationId" = ${user.organizationId} AND e.date >= ${from} AND e.date <= ${until} AND t."employeeId" IN (${Prisma.join(employeeIds)})
          GROUP BY 1, 2, 3, 4`
      : [],
    allocationTotals(employeeIds, today),
    db.department.findMany({ where: { organizationId: user.organizationId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  const counted = (r: { status: string }) => r.status === 'SUBMITTED' || r.status === 'APPROVED';
  const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : null);

  const rows = employees.map((e) => {
    const available = [...capacity.get(e.id)!.values()].reduce((n, d) => n + d.expected, 0);
    const mine = logged.filter((l) => l.employeeId === e.id);
    const loggedMinutes = mine.filter(counted).reduce((n, l) => n + l.minutes, 0);
    const billableMinutes = mine.filter((l) => counted(l) && l.billable).reduce((n, l) => n + l.minutes, 0);
    return {
      employee: { id: e.id, name: e.fullName, jobTitle: e.jobTitle, department: e.department?.name ?? null },
      availableMinutes: available, loggedMinutes, billableMinutes,
      draftMinutes: mine.filter((l) => !counted(l)).reduce((n, l) => n + l.minutes, 0),
      // Null when the person had no working time in the period (for example, on leave throughout).
      loggedPercent: pct(loggedMinutes, available),
      billablePercent: pct(billableMinutes, available),
      allocatedPercent: allocated.get(e.id) ?? 0,
      leavingOn: e.status === 'ON_NOTICE' ? e.lastWorkingDay : null,
    };
  });
  const sum = (k: 'availableMinutes' | 'loggedMinutes' | 'billableMinutes') => rows.reduce((n, r) => n + r[k], 0);

  const projectIds = [...new Set(logged.filter(counted).map((l) => l.projectId))];
  const projects = projectIds.length ? await db.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, name: true, code: true, client: true, billable: true } }) : [];
  return {
    from, to: until, departments, policy,
    totals: {
      people: rows.length, availableMinutes: sum('availableMinutes'), loggedMinutes: sum('loggedMinutes'), billableMinutes: sum('billableMinutes'),
      loggedPercent: pct(sum('loggedMinutes'), sum('availableMinutes')), billablePercent: pct(sum('billableMinutes'), sum('availableMinutes')),
      // Planning signals, as of today.
      unallocated: rows.filter((r) => r.allocatedPercent === 0).length,
      overAllocated: rows.filter((r) => r.allocatedPercent > 100).length,
    },
    rows,
    projects: projects.map((p) => {
      const mine = logged.filter((l) => counted(l) && l.projectId === p.id);
      return { ...p, minutes: mine.reduce((n, l) => n + l.minutes, 0), people: new Set(mine.map((l) => l.employeeId)).size };
    }).sort((a, b) => b.minutes - a.minutes),
  };
}
