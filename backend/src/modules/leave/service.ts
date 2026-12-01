import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { addDays } from '../../shared/dates.js';
import { db } from '../../shared/db.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { reportingLineIds } from '../../shared/scope.js';
import { localDate } from '../../shared/tz.js';
import { notify } from '../notifications/service.js';
import { countLeaveDays, grantsFor, isoDate, parseDate, round2 } from '../time/calc.js';
import { approvableEmployeeIds, assertCanDecide, loadHolidays, loadPolicy, notifyApprovers } from '../time/policy.js';

/**
 * Leave.
 *
 * A balance is never stored: it is the sum of an append-only ledger (grants,
 * carry-forward, leave taken, reversals, adjustments), so every figure can be
 * explained. Grants are issued lazily and idempotently. Anything that reads or
 * changes one employee's balance takes a per-employee lock first, so two
 * requests can never spend the same days.
 */

const fieldError = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });
const dateString = z.iso.date('Enter a date.');
const WORKING: ('ACTIVE' | 'ON_NOTICE')[] = ['ACTIVE', 'ON_NOTICE'];
type Tx = Prisma.TransactionClient;

/** Serialises balance changes for one employee for the length of the transaction. */
const lockEmployee = (tx: Tx, employeeId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`leave:${employeeId}`}))`;

// ── Accrual ──

const ensured = new Set<string>(); // employee:year:month already brought up to date by this process
export const resetAccrualCache = () => ensured.clear();

/** Issues any grants and carry-forward the given employees are due as of `asOf`. Safe to call repeatedly. */
export async function ensureAccruals(organizationId: string, employeeIds: string[], asOf: Date) {
  const year = asOf.getUTCFullYear();
  const stamp = `${year}:${asOf.getUTCMonth()}`;
  const todo = [...new Set(employeeIds)].filter((id) => !ensured.has(`${id}:${stamp}`));
  if (!todo.length) return;

  const [types, employees] = await Promise.all([
    db.leaveType.findMany({ where: { organizationId, isActive: true, tracksBalance: true } }),
    db.employee.findMany({ where: { organizationId, id: { in: todo }, status: { in: WORKING } }, select: { id: true, joiningDate: true } }),
  ]);
  const rows: Prisma.LeaveLedgerEntryCreateManyInput[] = [];
  const grantRows = (y: number, list: typeof employees) => {
    for (const e of list)
      for (const t of types)
        for (const g of grantsFor({ annualDays: Number(t.annualDays), accrual: t.accrual }, y, e.joiningDate, asOf))
          rows.push({ organizationId, employeeId: e.id, leaveTypeId: t.id, year: y, kind: 'GRANT', days: g.days, dedupeKey: `grant:${e.id}:${t.id}:${y}:${g.key}` });
  };

  // Carry-forward needs last year's final balance, so finish last year's grants first — but only
  // for people who were already tracked last year. An organisation that has just started using
  // leave does not get a year of back-dated grants.
  const carryTypes = types.filter((t) => Number(t.carryForwardMax) > 0);
  if (carryTypes.length && employees.length) {
    const tracked = await db.leaveLedgerEntry.groupBy({ by: ['employeeId'], where: { employeeId: { in: employees.map((e) => e.id) }, year: year - 1 } });
    const trackedIds = new Set(tracked.map((t) => t.employeeId));
    const veterans = employees.filter((e) => trackedIds.has(e.id));
    if (veterans.length) {
      grantRows(year - 1, veterans);
      if (rows.length) await db.leaveLedgerEntry.createMany({ data: rows.splice(0), skipDuplicates: true });
      const sums = await db.leaveLedgerEntry.groupBy({ by: ['employeeId', 'leaveTypeId'], where: { employeeId: { in: veterans.map((e) => e.id) }, leaveTypeId: { in: carryTypes.map((t) => t.id) }, year: year - 1 }, _sum: { days: true } });
      for (const s of sums) {
        const max = Number(carryTypes.find((t) => t.id === s.leaveTypeId)!.carryForwardMax);
        const days = Math.min(Math.max(Number(s._sum.days ?? 0), 0), max);
        // Written even when zero, so the carry is decided once and later corrections to last year cannot change it.
        rows.push({ organizationId, employeeId: s.employeeId, leaveTypeId: s.leaveTypeId, year, kind: 'CARRY_FORWARD', days, note: `From ${year - 1}`, dedupeKey: `carry:${s.employeeId}:${s.leaveTypeId}:${year}` });
      }
    }
  }
  grantRows(year, employees);
  if (rows.length) await db.leaveLedgerEntry.createMany({ data: rows, skipDuplicates: true });
  for (const id of todo) ensured.add(`${id}:${stamp}`);
}

// ── Balances ──

export interface Balance {
  leaveTypeId: string;
  name: string;
  code: string;
  isPaid: boolean;
  tracksBalance: boolean;
  allowHalfDay: boolean;
  granted: number;
  carried: number;
  adjusted: number;
  taken: number;
  balance: number;
  /** Requested and not yet decided. */
  pending: number;
  /** What a new request may use: balance minus pending. */
  available: number;
}

export async function balancesFor(organizationId: string, employeeIds: string[], year: number, client: Tx | typeof db = db): Promise<Map<string, Balance[]>> {
  const [types, sums, pending] = await Promise.all([
    client.leaveType.findMany({ where: { organizationId, isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
    client.leaveLedgerEntry.groupBy({ by: ['employeeId', 'leaveTypeId', 'kind'], where: { employeeId: { in: employeeIds }, year }, _sum: { days: true } }),
    client.leaveRequest.groupBy({ by: ['employeeId', 'leaveTypeId'], where: { employeeId: { in: employeeIds }, status: 'PENDING', startDate: { gte: new Date(Date.UTC(year, 0, 1)), lte: new Date(Date.UTC(year, 11, 31)) } }, _sum: { days: true } }),
  ]);
  const out = new Map<string, Balance[]>();
  for (const id of employeeIds) {
    out.set(id, types.map((t) => {
      const sum = (...kinds: string[]) => sums.filter((s) => s.employeeId === id && s.leaveTypeId === t.id && kinds.includes(s.kind)).reduce((n, s) => n + Number(s._sum.days ?? 0), 0);
      const granted = sum('GRANT'), carried = sum('CARRY_FORWARD'), adjusted = sum('ADJUSTMENT'), taken = -sum('TAKEN', 'REVERSAL');
      const balance = round2(granted + carried + adjusted - taken);
      const waiting = Number(pending.find((p) => p.employeeId === id && p.leaveTypeId === t.id)?._sum.days ?? 0);
      return { leaveTypeId: t.id, name: t.name, code: t.code, isPaid: t.isPaid, tracksBalance: t.tracksBalance, allowHalfDay: t.allowHalfDay, granted: round2(granted), carried: round2(carried), adjusted: round2(adjusted), taken: round2(taken), balance, pending: waiting, available: round2(balance - waiting) };
    }));
  }
  return out;
}

/**
 * The balance a request is checked against. For this year that is the ledger. A request for
 * next year is checked against what will have been granted by its first day, since those
 * grants are not on the ledger yet.
 */
async function balanceForRequest(client: Tx | typeof db, organizationId: string, employee: { id: string; joiningDate: Date }, type: { id: string; annualDays: Prisma.Decimal; accrual: 'UPFRONT' | 'MONTHLY' }, startDate: Date, today: Date) {
  const year = startDate.getUTCFullYear();
  const b = (await balancesFor(organizationId, [employee.id], year, client)).get(employee.id)!.find((x) => x.leaveTypeId === type.id)!;
  if (year <= today.getUTCFullYear()) return { balance: b.balance, available: b.available };
  const due = grantsFor({ annualDays: Number(type.annualDays), accrual: type.accrual }, year, employee.joiningDate, startDate).reduce((n, g) => n + g.days, 0);
  return { balance: round2(b.balance + due), available: round2(b.available + due) };
}

// ── Requests ──

export const requestInput = z.object({
  leaveTypeId: z.string().min(1, 'Choose a leave type.'),
  startDate: dateString,
  endDate: dateString,
  startHalf: z.boolean().default(false),
  endHalf: z.boolean().default(false),
  reason: z.string().trim().max(500).optional(),
});
type RequestInput = z.infer<typeof requestInput>;

const requestInclude = {
  leaveType: { select: { name: true, code: true, isPaid: true } },
  employee: { select: { id: true, fullName: true, jobTitle: true, department: { select: { name: true } } } },
  decidedBy: { select: { name: true } },
} as const;
type RequestRow = Prisma.LeaveRequestGetPayload<{ include: typeof requestInclude }>;

function present(r: RequestRow, user: AuthUser, today: Date, canDecide: boolean) {
  const own = r.employeeId === user.employeeId;
  const manage = can(user.systemRole, 'leave:manage');
  return {
    id: r.id, startDate: r.startDate, endDate: r.endDate, startHalf: r.startHalf, endHalf: r.endHalf, days: Number(r.days), reason: r.reason, status: r.status,
    decidedBy: r.decidedBy?.name ?? null, decidedAt: r.decidedAt, decisionNote: r.decisionNote, createdAt: r.createdAt, isDemo: r.isDemo,
    type: r.leaveType,
    employee: { id: r.employee.id, name: r.employee.fullName, jobTitle: r.employee.jobTitle, department: r.employee.department?.name ?? null },
    can: {
      decide: r.status === 'PENDING' && canDecide && !own,
      // Your own: any pending request, or approved leave that has not started. People operations can also withdraw approved leave for others.
      cancel: (own && (r.status === 'PENDING' || (r.status === 'APPROVED' && r.startDate.getTime() > today.getTime()))) || (!own && manage && r.status === 'APPROVED'),
    },
  };
}

/** Validates a request against the calendar and the employee's record, and prices it in working days. */
async function evaluate(organizationId: string, employeeId: string, input: RequestInput) {
  const startDate = parseDate(input.startDate);
  const endDate = parseDate(input.endDate);
  if (endDate < startDate) throw fieldError('endDate', 'The last day cannot be before the first day.');
  if (startDate.getUTCFullYear() !== endDate.getUTCFullYear()) throw fieldError('endDate', 'Leave cannot cross into a new year. Make one request for each year.');

  const [policy, type, employee] = await Promise.all([
    loadPolicy(organizationId),
    db.leaveType.findFirst({ where: { id: input.leaveTypeId, organizationId, isActive: true } }),
    db.employee.findFirst({ where: { id: employeeId, organizationId }, select: { id: true, fullName: true, joiningDate: true, lastWorkingDay: true, location: true, status: true } }),
  ]);
  if (!type) throw fieldError('leaveTypeId', 'Choose a leave type.');
  if (!employee || !WORKING.includes(employee.status as 'ACTIVE')) throw forbidden('Leave can be requested once you have joined.');
  const today = localDate(policy.timezone);
  if (startDate < employee.joiningDate) throw fieldError('startDate', 'This is before your joining date.');
  if (employee.lastWorkingDay && endDate > employee.lastWorkingDay) throw fieldError('endDate', 'This is after your last working day.');
  if (startDate < addDays(today, -30)) throw fieldError('startDate', 'Leave can be recorded up to 30 days back. Ask People Operations for anything older.');
  if (endDate > addDays(today, 366)) throw fieldError('endDate', 'Leave can be requested up to a year ahead.');
  const startHalf = input.startHalf && type.allowHalfDay;
  const endHalf = input.endHalf && type.allowHalfDay && startDate.getTime() !== endDate.getTime();
  if ((input.startHalf || input.endHalf) && !type.allowHalfDay) throw fieldError('startHalf', `${type.name} cannot be taken as a half day.`);

  const holidays = (await loadHolidays(organizationId, startDate, endDate)).forLocation(employee.location);
  const span = { startDate, endDate, startHalf, endHalf };
  const days = countLeaveDays(span, policy, holidays);
  return { ...span, days, type, employee, today, year: startDate.getUTCFullYear() };
}

async function overlapping(client: Tx | typeof db, employeeId: string, startDate: Date, endDate: Date) {
  return client.leaveRequest.findFirst({ where: { employeeId, status: { in: ['PENDING', 'APPROVED'] }, startDate: { lte: endDate }, endDate: { gte: startDate } }, select: { startDate: true, endDate: true, status: true } });
}

const requireEmployee = (user: AuthUser) => {
  if (!user.employeeId) throw forbidden('Your login is not linked to an employee record, so it has no leave.');
  return user.employeeId;
};

/** What a request would cost, without making it. Lets the form show the number before submitting. */
export async function previewRequest(user: AuthUser, input: RequestInput) {
  const employeeId = requireEmployee(user);
  const e = await evaluate(user.organizationId, employeeId, input);
  await ensureAccruals(user.organizationId, [employeeId], e.today);
  const balance = await balanceForRequest(db, user.organizationId, e.employee, e.type, e.startDate, e.today);
  const clash = await overlapping(db, employeeId, e.startDate, e.endDate);
  return {
    days: e.days,
    available: e.type.tracksBalance ? balance.available : null,
    after: e.type.tracksBalance ? round2(balance.available - e.days) : null,
    problem: e.days === 0 ? 'There are no working days in this range.' : clash ? `You already have ${clash.status === 'PENDING' ? 'a pending request' : 'approved leave'} from ${isoDate(clash.startDate)} to ${isoDate(clash.endDate)}.` : e.type.tracksBalance && balance.available < e.days ? `You have ${balance.available} day${balance.available === 1 ? '' : 's'} of ${e.type.name} available.` : null,
  };
}

export async function createRequest(user: AuthUser, input: RequestInput) {
  const employeeId = requireEmployee(user);
  const e = await evaluate(user.organizationId, employeeId, input);
  if (e.days === 0) throw fieldError('startDate', 'There are no working days in this range.');
  await ensureAccruals(user.organizationId, [employeeId], e.today);

  const created = await db.$transaction(async (tx) => {
    await lockEmployee(tx, employeeId);
    const clash = await overlapping(tx, employeeId, e.startDate, e.endDate);
    if (clash) throw fieldError('startDate', `This overlaps ${clash.status === 'PENDING' ? 'a pending request' : 'approved leave'} from ${isoDate(clash.startDate)} to ${isoDate(clash.endDate)}.`);
    if (e.type.tracksBalance) {
      const b = await balanceForRequest(tx, user.organizationId, e.employee, e.type, e.startDate, e.today);
      if (b.available < e.days) throw fieldError('leaveTypeId', `You have ${b.available} day${b.available === 1 ? '' : 's'} of ${e.type.name} available, and this needs ${e.days}.`);
    }
    const row = await tx.leaveRequest.create({ data: { organizationId: user.organizationId, employeeId, leaveTypeId: e.type.id, startDate: e.startDate, endDate: e.endDate, startHalf: e.startHalf, endHalf: e.endHalf, days: e.days, reason: input.reason || null }, include: requestInclude });
    await audit(user, { action: 'leave.requested', entityType: 'LeaveRequest', entityId: row.id, employeeId, summary: `${e.employee.fullName} requested ${e.days} day${e.days === 1 ? '' : 's'} of ${e.type.name}` }, tx);
    return row;
  });
  await notifyApprovers(user.organizationId, employeeId, { type: 'LEAVE_REQUESTED', title: `${e.employee.fullName} requested leave`, body: `${e.days} day${e.days === 1 ? '' : 's'} of ${e.type.name}, ${isoDate(e.startDate)}${e.days > 1 || e.startDate < e.endDate ? ` to ${isoDate(e.endDate)}` : ''}.`, link: '/leave?tab=approvals' });
  return present(created, user, e.today, false);
}

export const decisionInput = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(500).optional() });

export async function decideRequest(user: AuthUser, id: string, input: z.infer<typeof decisionInput>) {
  const found = await db.leaveRequest.findFirst({ where: { id, organizationId: user.organizationId }, select: { employeeId: true } });
  if (!found) throw notFound('Leave request');
  await assertCanDecide(user, found.employeeId, 'leave:manage', 'Leave request');
  if (input.decision === 'REJECT' && (input.note?.length ?? 0) < 5) throw fieldError('note', 'Say why, so the employee knows what to change.');
  const policy = await loadPolicy(user.organizationId);
  const today = localDate(policy.timezone);
  await ensureAccruals(user.organizationId, [found.employeeId], today);

  const updated = await db.$transaction(async (tx) => {
    await lockEmployee(tx, found.employeeId);
    const r = await tx.leaveRequest.findUniqueOrThrow({ where: { id }, include: { leaveType: true, employee: { select: { id: true, joiningDate: true } } } });
    if (r.status !== 'PENDING') throw conflict(`This request was already ${r.status.toLowerCase()}.`);
    const days = Number(r.days);
    if (input.decision === 'APPROVE') {
      if (r.leaveType.tracksBalance) {
        const b = await balanceForRequest(tx, user.organizationId, r.employee, r.leaveType, r.startDate, today);
        if (b.balance < days) throw conflict(`The balance is now ${b.balance} day(s), which does not cover this request.`);
      }
      await tx.leaveLedgerEntry.create({ data: { organizationId: user.organizationId, employeeId: r.employeeId, leaveTypeId: r.leaveTypeId, year: r.startDate.getUTCFullYear(), kind: 'TAKEN', days: -days, leaveRequestId: r.id, actorId: user.id } });
    }
    const row = await tx.leaveRequest.update({ where: { id }, data: { status: input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', decidedById: user.id, decidedAt: new Date(), decisionNote: input.note || null }, include: requestInclude });
    await audit(user, { action: input.decision === 'APPROVE' ? 'leave.approved' : 'leave.rejected', entityType: 'LeaveRequest', entityId: id, employeeId: r.employeeId, summary: `${input.decision === 'APPROVE' ? 'Approved' : 'Rejected'} ${days} day${days === 1 ? '' : 's'} of ${r.leaveType.name} for ${row.employee.fullName}` }, tx);
    const recipient = await tx.user.findFirst({ where: { employeeId: r.employeeId, isActive: true }, select: { id: true } });
    await notify(user.organizationId, [recipient ? { userId: recipient.id, type: 'LEAVE_DECIDED', title: `Leave ${input.decision === 'APPROVE' ? 'approved' : 'not approved'}`, body: `${r.leaveType.name}, ${isoDate(r.startDate)} to ${isoDate(r.endDate)}.${input.note ? ` ${user.name}: ${input.note}` : ''}`, link: '/leave' } : null], tx);
    return row;
  });
  return present(updated, user, today, true);
}

export async function cancelRequest(user: AuthUser, id: string, reason?: string) {
  const found = await db.leaveRequest.findFirst({ where: { id, organizationId: user.organizationId }, select: { employeeId: true } });
  const own = found?.employeeId === user.employeeId;
  if (!found || (!own && !can(user.systemRole, 'leave:manage'))) throw notFound('Leave request');
  const policy = await loadPolicy(user.organizationId);
  const today = localDate(policy.timezone);

  const updated = await db.$transaction(async (tx) => {
    await lockEmployee(tx, found.employeeId);
    const r = await tx.leaveRequest.findUniqueOrThrow({ where: { id }, include: { leaveType: true } });
    if (r.status !== 'PENDING' && r.status !== 'APPROVED') throw conflict(`This request was already ${r.status.toLowerCase()}.`);
    if (own && r.status === 'APPROVED' && r.startDate.getTime() <= today.getTime()) throw conflict('This leave has already started. Ask People Operations to change it.');
    if (!own && r.status !== 'APPROVED') throw conflict('Only the employee can withdraw a pending request. You can reject it instead.');
    if (!own && (reason?.length ?? 0) < 5) throw fieldError('reason', 'Say why this leave is being withdrawn.');
    if (r.status === 'APPROVED') {
      // Give the days back with a new entry; the original stays in the ledger.
      await tx.leaveLedgerEntry.create({ data: { organizationId: user.organizationId, employeeId: r.employeeId, leaveTypeId: r.leaveTypeId, year: r.startDate.getUTCFullYear(), kind: 'REVERSAL', days: Number(r.days), leaveRequestId: r.id, actorId: user.id, note: reason || 'Cancelled' } });
    }
    const row = await tx.leaveRequest.update({ where: { id }, data: { status: 'CANCELLED', decisionNote: own ? r.decisionNote : reason, ...(own ? {} : { decidedById: user.id, decidedAt: new Date() }) }, include: requestInclude });
    await audit(user, { action: 'leave.cancelled', entityType: 'LeaveRequest', entityId: id, employeeId: r.employeeId, summary: `${own ? 'Cancelled' : 'Withdrew'} ${Number(r.days)} day(s) of ${r.leaveType.name} for ${row.employee.fullName}` }, tx);
    if (!own) {
      const recipient = await tx.user.findFirst({ where: { employeeId: r.employeeId, isActive: true }, select: { id: true } });
      await notify(user.organizationId, [recipient ? { userId: recipient.id, type: 'LEAVE_DECIDED', title: 'Approved leave withdrawn', body: `${r.leaveType.name}, ${isoDate(r.startDate)} to ${isoDate(r.endDate)}. ${user.name}: ${reason}`, link: '/leave' } : null], tx);
    }
    return row;
  });
  return present(updated, user, today, false);
}

// ── Views ──

/** Everything the "My leave" page shows. */
export async function myLeave(user: AuthUser) {
  const policy = await loadPolicy(user.organizationId);
  const today = localDate(policy.timezone);
  const year = today.getUTCFullYear();
  const approvable = await approvableEmployeeIds(user, 'leave:manage');
  const canApprove = approvable === 'ALL' || approvable.length > 0;
  const upcoming = await loadHolidays(user.organizationId, today, addDays(today, 365));
  const base = { year, today, canApprove, canManage: can(user.systemRole, 'leave:manage'), policy };
  if (!user.employeeId) return { ...base, linked: false as const, balances: [], requests: [], holidays: upcoming.rows.slice(0, 8).map((h) => ({ date: h.date, name: h.name, location: h.location || null })) };

  const employee = await db.employee.findUniqueOrThrow({ where: { id: user.employeeId }, select: { location: true, status: true, joiningDate: true } });
  await ensureAccruals(user.organizationId, [user.employeeId], today);
  const [balances, requests] = await Promise.all([
    balancesFor(user.organizationId, [user.employeeId], year),
    db.leaveRequest.findMany({ where: { employeeId: user.employeeId }, include: requestInclude, orderBy: [{ startDate: 'desc' }], take: 50 }),
  ]);
  const mine = upcoming.forLocation(employee.location);
  return {
    ...base, linked: true as const,
    canRequest: WORKING.includes(employee.status as 'ACTIVE'),
    balances: balances.get(user.employeeId)!,
    requests: requests.map((r) => present(r, user, today, false)),
    holidays: upcoming.rows.filter((h) => mine.has(isoDate(h.date))).slice(0, 8).map((h) => ({ date: h.date, name: h.name, location: h.location || null })),
  };
}

export const approvalsQuery = z.object({ status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']).default('PENDING'), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) });

/** Requests the user may decide (never their own), with the requester's balance alongside. */
export async function listApprovals(user: AuthUser, q: z.infer<typeof approvalsQuery>) {
  const ids = await approvableEmployeeIds(user, 'leave:manage');
  const where: Prisma.LeaveRequestWhereInput = {
    organizationId: user.organizationId, status: q.status,
    ...(ids === 'ALL' ? {} : { employeeId: { in: ids } }),
    ...(user.employeeId ? { NOT: { employeeId: user.employeeId } } : {}),
  };
  const policy = await loadPolicy(user.organizationId);
  const today = localDate(policy.timezone);
  const [total, rows] = await Promise.all([
    db.leaveRequest.count({ where }),
    db.leaveRequest.findMany({ where, include: requestInclude, orderBy: q.status === 'PENDING' ? [{ startDate: 'asc' }] : [{ updatedAt: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
  ]);
  const employeeIds = [...new Set(rows.map((r) => r.employeeId))];
  await ensureAccruals(user.organizationId, employeeIds, today);
  const balances = employeeIds.length ? await balancesFor(user.organizationId, employeeIds, today.getUTCFullYear()) : new Map<string, Balance[]>();
  // Who else in the same team is already off on those days: the thing an approver most needs to know.
  const items = await Promise.all(rows.map(async (r) => {
    const b = balances.get(r.employeeId)?.find((x) => x.leaveTypeId === r.leaveTypeId);
    const alsoOff = q.status === 'PENDING'
      ? await db.leaveRequest.findMany({ where: { organizationId: user.organizationId, status: 'APPROVED', id: { not: r.id }, startDate: { lte: r.endDate }, endDate: { gte: r.startDate }, employee: { managerId: (await db.employee.findUnique({ where: { id: r.employeeId }, select: { managerId: true } }))?.managerId ?? '-' } }, select: { employee: { select: { fullName: true } } }, take: 5 })
      : [];
    return { ...present(r, user, today, true), balance: b && b.tracksBalance ? b.balance : null, alsoOff: [...new Set(alsoOff.map((a) => a.employee.fullName))] };
  }));
  return { items, total, page: q.page, pageSize: q.pageSize };
}

export const calendarQuery = z.object({ from: dateString, to: dateString });

/** Who is off, for the people this user can see. Reasons are never included. */
export async function teamCalendar(user: AuthUser, q: z.infer<typeof calendarQuery>) {
  const from = parseDate(q.from), to = parseDate(q.to);
  if (to < from || to.getTime() - from.getTime() > 92 * 86_400_000) throw badRequest('Choose a range of up to three months.');
  const ids = await approvableEmployeeIds(user, 'leave:manage');
  const visible = ids === 'ALL' ? undefined : [...ids, ...(user.employeeId ? [user.employeeId] : [])];
  const rows = await db.leaveRequest.findMany({
    where: { organizationId: user.organizationId, status: { in: ['APPROVED', 'PENDING'] }, startDate: { lte: to }, endDate: { gte: from }, ...(visible ? { employeeId: { in: visible } } : {}) },
    select: { id: true, startDate: true, endDate: true, startHalf: true, endHalf: true, days: true, status: true, leaveType: { select: { name: true } }, employee: { select: { id: true, fullName: true, jobTitle: true, department: { select: { name: true } } } } },
    orderBy: [{ startDate: 'asc' }], take: 500,
  });
  const holidays = await loadHolidays(user.organizationId, from, to);
  return {
    items: rows.map((r) => ({ id: r.id, startDate: r.startDate, endDate: r.endDate, startHalf: r.startHalf, endHalf: r.endHalf, days: Number(r.days), status: r.status, type: r.leaveType.name, employee: { id: r.employee.id, name: r.employee.fullName, jobTitle: r.employee.jobTitle, department: r.employee.department?.name ?? null } })),
    holidays: holidays.rows.map((h) => ({ date: h.date, name: h.name, location: h.location || null })),
  };
}

/** One employee's balances and ledger, for people operations and their managers. */
export async function employeeLeave(user: AuthUser, employeeId: string) {
  const own = user.employeeId === employeeId;
  const manage = can(user.systemRole, 'leave:manage');
  if (!own && !manage && !(user.employeeId && (await reportingLineIds(user.employeeId)).includes(employeeId))) throw notFound('Employee');
  const employee = await db.employee.findFirst({ where: { id: employeeId, organizationId: user.organizationId }, select: { id: true, fullName: true } });
  if (!employee) throw notFound('Employee');
  const policy = await loadPolicy(user.organizationId);
  const today = localDate(policy.timezone);
  const year = today.getUTCFullYear();
  await ensureAccruals(user.organizationId, [employeeId], today);
  const [balances, ledger] = await Promise.all([
    balancesFor(user.organizationId, [employeeId], year),
    db.leaveLedgerEntry.findMany({ where: { employeeId, year, NOT: { days: 0 } }, orderBy: { createdAt: 'desc' }, take: 100, select: { id: true, kind: true, days: true, note: true, createdAt: true, leaveType: { select: { name: true } }, actor: { select: { name: true } } } }),
  ]);
  return {
    employee: { id: employee.id, name: employee.fullName }, year,
    balances: balances.get(employeeId)!,
    ledger: ledger.map((l) => ({ id: l.id, kind: l.kind, days: Number(l.days), note: l.note, createdAt: l.createdAt, type: l.leaveType.name, actor: l.actor?.name ?? null })),
    canAdjust: manage && !own,
  };
}

// ── Administration ──

export const typeInput = z.object({
  name: z.string().trim().min(2, 'Enter a name.').max(60),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,8}$/, '2 to 8 letters or digits.'),
  annualDays: z.number().min(0).max(366).multipleOf(0.5, 'Use whole or half days.'),
  accrual: z.enum(['UPFRONT', 'MONTHLY']),
  carryForwardMax: z.number().min(0).max(366).multipleOf(0.5, 'Use whole or half days.'),
  isPaid: z.boolean(),
  tracksBalance: z.boolean(),
  allowHalfDay: z.boolean(),
  encashable: z.boolean().default(false),
  isActive: z.boolean().default(true),
});

export async function listTypes(organizationId: string) {
  const rows = await db.leaveType.findMany({ where: { organizationId }, orderBy: [{ isActive: 'desc' }, { sortOrder: 'asc' }, { name: 'asc' }] });
  return rows.map((t) => ({ ...t, annualDays: Number(t.annualDays), carryForwardMax: Number(t.carryForwardMax) }));
}

export async function saveType(user: AuthUser, id: string | null, input: z.infer<typeof typeInput>) {
  if (id && !(await db.leaveType.findFirst({ where: { id, organizationId: user.organizationId }, select: { id: true } }))) throw notFound('Leave type');
  const row = id
    ? await db.leaveType.update({ where: { id }, data: input })
    : await db.leaveType.create({ data: { ...input, organizationId: user.organizationId, sortOrder: await db.leaveType.count({ where: { organizationId: user.organizationId } }) } });
  await audit(user, { action: id ? 'leave.type_updated' : 'leave.type_created', entityType: 'LeaveType', entityId: row.id, summary: `${id ? 'Updated' : 'Created'} leave type ${row.name}` });
  resetAccrualCache(); // entitlements may have changed
  return { ...row, annualDays: Number(row.annualDays), carryForwardMax: Number(row.carryForwardMax) };
}

export const holidayInput = z.object({ date: dateString, name: z.string().trim().min(2, 'Enter a name.').max(80), location: z.string().trim().max(60).default('') });

export async function listHolidays(organizationId: string, year: number) {
  const rows = await db.holiday.findMany({ where: { organizationId, date: { gte: new Date(Date.UTC(year, 0, 1)), lte: new Date(Date.UTC(year, 11, 31)) } }, orderBy: { date: 'asc' } });
  const locations = await db.employee.findMany({ where: { organizationId }, distinct: ['location'], select: { location: true }, orderBy: { location: 'asc' } });
  return { year, items: rows.map((h) => ({ id: h.id, date: h.date, name: h.name, location: h.location || null })), locations: locations.map((l) => l.location) };
}

export async function addHoliday(user: AuthUser, input: z.infer<typeof holidayInput>) {
  const date = parseDate(input.date);
  if (await db.holiday.findFirst({ where: { organizationId: user.organizationId, date, location: input.location } })) throw fieldError('date', 'There is already a holiday on this date for this location.');
  const row = await db.holiday.create({ data: { organizationId: user.organizationId, date, name: input.name, location: input.location } });
  await audit(user, { action: 'holiday.created', entityType: 'Holiday', entityId: row.id, summary: `Added holiday ${row.name} on ${input.date}` });
  return { id: row.id, date: row.date, name: row.name, location: row.location || null };
}

export async function removeHoliday(user: AuthUser, id: string) {
  const row = await db.holiday.findFirst({ where: { id, organizationId: user.organizationId } });
  if (!row) throw notFound('Holiday');
  await db.holiday.delete({ where: { id } });
  await audit(user, { action: 'holiday.deleted', entityType: 'Holiday', entityId: id, summary: `Removed holiday ${row.name} on ${isoDate(row.date)}` });
}

export const adjustmentInput = z.object({
  employeeId: z.string(),
  leaveTypeId: z.string().min(1, 'Choose a leave type.'),
  days: z.number().min(-366).max(366).multipleOf(0.5, 'Use whole or half days.').refine((d) => d !== 0, 'Enter a number of days.'),
  note: z.string().trim().min(5, 'Say why, for the record.').max(300),
});

/** A manual correction to a balance. Always explained, and never to your own. */
export async function adjustBalance(user: AuthUser, input: z.infer<typeof adjustmentInput>) {
  if (input.employeeId === user.employeeId) throw forbidden('You cannot adjust your own balance.');
  const [employee, type, policy] = await Promise.all([
    db.employee.findFirst({ where: { id: input.employeeId, organizationId: user.organizationId }, select: { id: true, fullName: true } }),
    db.leaveType.findFirst({ where: { id: input.leaveTypeId, organizationId: user.organizationId, tracksBalance: true } }),
    loadPolicy(user.organizationId),
  ]);
  if (!employee) throw notFound('Employee');
  if (!type) throw fieldError('leaveTypeId', 'Choose a leave type that has a balance.');
  const today = localDate(policy.timezone);
  const year = today.getUTCFullYear();
  await ensureAccruals(user.organizationId, [employee.id], today);
  await db.$transaction(async (tx) => {
    await lockEmployee(tx, employee.id);
    const b = (await balancesFor(user.organizationId, [employee.id], year, tx)).get(employee.id)!.find((x) => x.leaveTypeId === type.id)!;
    if (b.available + input.days < 0) throw fieldError('days', `That would take the balance below zero. ${b.available} day(s) are available.`);
    const entry = await tx.leaveLedgerEntry.create({ data: { organizationId: user.organizationId, employeeId: employee.id, leaveTypeId: type.id, year, kind: 'ADJUSTMENT', days: input.days, note: input.note, actorId: user.id } });
    await audit(user, { action: 'leave.adjusted', entityType: 'LeaveLedgerEntry', entityId: entry.id, employeeId: employee.id, summary: `Adjusted ${employee.fullName}'s ${type.name} balance by ${input.days > 0 ? '+' : ''}${input.days} day(s)` }, tx);
  });
  return employeeLeave(user, employee.id);
}
