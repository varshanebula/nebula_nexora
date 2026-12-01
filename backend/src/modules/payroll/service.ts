import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { decryptJson, encryptJson } from '../../shared/crypto.js';
import { db } from '../../shared/db.js';
import { AppError, conflict, forbidden, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { localDate } from '../../shared/tz.js';
import { daysFor } from '../attendance/service.js';
import { notify } from '../notifications/service.js';
import { countLeaveDays, isoDate, parseDate } from '../time/calc.js';
import { loadHolidays, loadPolicy } from '../time/policy.js';
import { DEFAULT_SETTINGS, NOTHING_DECLARED, STATES, computePayslip, ctcParts, grossFromCtc, monthlyComponents, round2, settingsInput, structureInput, type PayPart, type PayrollSettings, type PayslipData, type StateRules, type Structure } from './calc.js';
import { financialYear, locationStates, rulesFor } from './statutory.js';
import { taxInputs } from './tax.js';

/**
 * Payroll.
 *
 * - Anything that belongs to one person (salary, payslip lines, adjustment and
 *   loan amounts) is stored encrypted. Audit entries and logs never carry amounts.
 * - A run is calculated as a draft and can be recalculated freely. Nothing else
 *   changes until it is approved: only then are loans reduced, adjustments
 *   consumed and payslips released to employees.
 * - Two people: whoever submitted a run cannot approve it.
 * - NEXORA does not move money. "Paid" records that someone made the transfer.
 * - Nobody sets their own salary, adjustment or loan.
 */

export const fieldError = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });
const SETTINGS_KEY = 'payroll.settings';
export const monthString = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month.');
type Tx = Prisma.TransactionClient;

/** Audit trail for payroll. Never linked to the employee's activity feed, never with amounts. */
export const log = (user: AuthUser, action: string, entityType: string, entityId: string, summary: string, metadata?: Prisma.InputJsonValue, client: Tx | typeof db = db) =>
  audit(user, { action: `payroll.${action}`, entityType, entityId, summary, metadata }, client);

export const monthLabel = (month: string) => new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(parseDate(`${month}-01`));
function monthRange(month: string) {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const start = new Date(Date.UTC(y, m - 1, 1));
  const end = new Date(Date.UTC(y, m, 0));
  return { start, end, calendarDays: end.getUTCDate() };
}
export const notSelf = (user: AuthUser, employeeId: string, what: string) => {
  if (user.employeeId === employeeId) throw forbidden(`You cannot change your own ${what}. Someone else in payroll must do it.`);
};
async function employeeInOrg(user: AuthUser, employeeId: string) {
  const e = await db.employee.findFirst({ where: { id: employeeId, organizationId: user.organizationId }, select: { id: true, fullName: true, jobTitle: true, joiningDate: true, lastWorkingDay: true, status: true, location: true } });
  if (!e) throw notFound('Employee');
  return e;
}
export const userNames = async (ids: (string | null)[]) => {
  const rows = await db.user.findMany({ where: { id: { in: ids.filter((i): i is string => !!i) } }, select: { id: true, name: true } });
  return (id: string | null) => rows.find((r) => r.id === id)?.name ?? null;
};

// ── Settings ──

export async function loadSettings(organizationId: string): Promise<PayrollSettings> {
  const row = await db.organizationSetting.findUnique({ where: { organizationId_key: { organizationId, key: SETTINGS_KEY } } });
  const parsed = settingsInput.safeParse(row?.value);
  return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

export async function saveSettings(user: AuthUser, input: PayrollSettings) {
  await db.organizationSetting.upsert({ where: { organizationId_key: { organizationId: user.organizationId, key: SETTINGS_KEY } }, update: { value: input }, create: { organizationId: user.organizationId, key: SETTINGS_KEY, value: input } });
  await log(user, 'settings_updated', 'OrganizationSetting', SETTINGS_KEY, 'Changed the payroll rates');
  return loadSettings(user.organizationId);
}

// ── Salaries ──

type StructureRow = { id: string; employeeId: string; effectiveFrom: Date; dataEncrypted: string; reason: string | null; createdById: string | null; createdAt: Date };
export const readStructure = (row: { dataEncrypted: string }) => structureInput.parse(decryptJson<Structure>(row.dataEncrypted));

/** The structure in force on a date, per employee. */
export async function structuresAt(employeeIds: string[], date: Date): Promise<Map<string, StructureRow>> {
  if (!employeeIds.length) return new Map();
  const rows = await db.salaryStructure.findMany({ where: { employeeId: { in: employeeIds }, effectiveFrom: { lte: date } }, orderBy: { effectiveFrom: 'asc' } });
  return new Map(rows.map((r) => [r.employeeId, r])); // later rows overwrite earlier ones
}

/** The state whose rules apply to someone: the one on their salary record, else their work location's. */
async function stateOf(organizationId: string, location: string, structure: Pick<Structure, 'state'>, month: string) {
  const [locations, rules] = await Promise.all([locationStates(organizationId), rulesFor(organizationId, month)]);
  const code = structure.state ?? locations.get(location) ?? null;
  return { code, name: code ? (STATES[code] ?? code) : null, from: structure.state ? ('salary' as const) : ('location' as const), location, rules: code ? (rules.get(code)?.data ?? null) : null };
}

const breakdown = (structure: Structure, settings: PayrollSettings, state?: { rules: StateRules | null }, month?: number) => {
  const slip = computePayslip({ structure, settings, calendarDays: 30, employedDays: 30, lopDays: 0, adjustments: [], loans: [], ...(state ? { stateRules: state.rules, month } : {}) });
  const ctc = ctcParts(structure, settings);
  return { ...structure, components: monthlyComponents(structure, settings), deductions: slip.deductions, employer: slip.employer, net: slip.net, employerCost: slip.employerCost, ctc: { ...ctc, annual: round2(ctc.monthlyCtc * 12) } };
};

export async function listSalaries(user: AuthUser) {
  const policy = await loadPolicy(user.organizationId);
  const today = localDate(policy.timezone);
  const employees = await db.employee.findMany({ where: { organizationId: user.organizationId, status: { not: 'DEPARTED' } }, select: { id: true, fullName: true, jobTitle: true, status: true, joiningDate: true, department: { select: { name: true } } }, orderBy: { fullName: 'asc' } });
  // Include structures that start in the future, so a joiner's salary shows before day one.
  const current = await structuresAt(employees.map((e) => e.id), new Date(Date.UTC(9999, 0, 1)));
  await log(user, 'salaries_viewed', 'SalaryStructure', 'list', `${user.name} viewed the salary list`);
  return {
    today, canPrepare: can(user.systemRole, 'payroll:prepare'),
    items: employees.map((e) => {
      const row = current.get(e.id);
      return {
        employee: { id: e.id, name: e.fullName, jobTitle: e.jobTitle, department: e.department?.name ?? null, status: e.status, joiningDate: e.joiningDate },
        monthlyGross: row ? readStructure(row).monthlyGross : null,
        annualCtc: row ? readStructure(row).annualCtc : null,
        effectiveFrom: row?.effectiveFrom ?? null,
        isSelf: e.id === user.employeeId,
      };
    }),
  };
}

/** One person's salary, with its history. Your own is always readable; anyone else's needs `payroll:view`. */
export async function getSalary(user: AuthUser, employeeId: string) {
  const own = user.employeeId === employeeId;
  if (!own && !can(user.systemRole, 'payroll:view')) throw notFound('Employee');
  const employee = await employeeInOrg(user, employeeId);
  const [rows, settings] = await Promise.all([db.salaryStructure.findMany({ where: { employeeId }, orderBy: { effectiveFrom: 'desc' } }), loadSettings(user.organizationId)]);
  const name = await userNames(rows.map((r) => r.createdById));
  if (!own) await log(user, 'salary_viewed', 'SalaryStructure', employeeId, `${user.name} viewed ${employee.fullName}'s salary`, { employeeId });
  const today = localDate((await loadPolicy(user.organizationId)).timezone);
  const inForce = rows.find((r) => r.effectiveFrom <= today) ?? rows.at(-1);
  const month = isoDate(today).slice(0, 7);
  const state = await stateOf(user.organizationId, employee.location, inForce ? readStructure(inForce) : { state: null }, month);
  return {
    employee: { id: employee.id, name: employee.fullName, jobTitle: employee.jobTitle, location: employee.location },
    state: { code: state.code, name: state.name, from: state.from, hasRules: !!state.rules },
    current: inForce ? { effectiveFrom: inForce.effectiveFrom, ...breakdown(readStructure(inForce), settings, state, Number(month.slice(5))) } : null,
    history: rows.map((r) => ({ id: r.id, effectiveFrom: r.effectiveFrom, monthlyGross: readStructure(r).monthlyGross, reason: r.reason, by: name(r.createdById), createdAt: r.createdAt })),
    canChange: !own && can(user.systemRole, 'payroll:prepare'),
  };
}

export const salaryInput = structureInput.extend({
  effectiveFrom: z.iso.date('Enter a date.'),
  reason: z.string().trim().min(3, 'Say why, for the record.').max(200),
  /** When the date falls in months already paid: start the new salary after them and pay the difference for those months. */
  arrears: z.boolean().default(false),
});
export const previewInput = structureInput.extend({ employeeId: z.string().optional() });
export const ctcInput = z.object({ annualCtc: z.number().min(12, 'Enter the yearly cost-to-company.').max(12_000_000_000), basicPercent: z.number().min(10).max(100).nullish().transform((v) => v ?? null), pf: z.boolean().default(true), esi: z.boolean().default(true) });

/** What a salary would look like for a full month, before saving it. With a person, under their state's rules. */
export async function previewSalary(user: AuthUser, input: z.infer<typeof previewInput>) {
  const { employeeId, ...structure } = input;
  const settings = await loadSettings(user.organizationId);
  if (!employeeId) return breakdown(structure, settings);
  const employee = await employeeInOrg(user, employeeId);
  const month = isoDate(localDate((await loadPolicy(user.organizationId)).timezone)).slice(0, 7);
  const state = await stateOf(user.organizationId, employee.location, structure, month);
  return { ...breakdown(structure, settings, state, Number(month.slice(5))), stateUsed: { code: state.code, name: state.name, from: state.from, hasRules: !!state.rules } };
}

/** The monthly gross a yearly cost-to-company works out to, under the organisation's definition of CTC. */
export async function fromCtc(user: AuthUser, input: z.infer<typeof ctcInput>) {
  const settings = await loadSettings(user.organizationId);
  return { ...grossFromCtc(input.annualCtc, input, settings), includes: settings.ctc };
}

const nextMonth = (month: string) => { const [y, m] = month.split('-').map(Number) as [number, number]; return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`; };

export async function setSalary(user: AuthUser, employeeId: string, input: z.infer<typeof salaryInput>) {
  notSelf(user, employeeId, 'salary');
  const employee = await employeeInOrg(user, employeeId);
  const effectiveFrom = parseDate(input.effectiveFrom);
  if (effectiveFrom < employee.joiningDate) throw fieldError('effectiveFrom', 'This is before their joining date.');
  // A month that has been approved was paid on the old figure and must not change underneath it.
  const month = isoDate(effectiveFrom).slice(0, 7);
  const locked = await db.payrollRun.findFirst({ where: { organizationId: user.organizationId, month: { gte: month }, status: { in: ['APPROVED', 'PAID'] } }, orderBy: { month: 'desc' }, select: { month: true } });
  const { effectiveFrom: _e, reason, arrears: payArrears, ...structure } = input;
  if (locked && !payArrears) throw fieldError('effectiveFrom', `Payroll for ${monthLabel(locked.month)} is already approved. Choose a later date, or pay the difference for the months already paid as arrears.`);

  // Months already paid are never rewritten. The new salary starts in the first open month,
  // and what the earlier months fell short by is paid there as one line.
  let startsOn = effectiveFrom;
  let owed: { amount: number; month: string; label: string } | null = null;
  if (locked) {
    const payIn = nextMonth(locked.month);
    await monthOpen(user.organizationId, payIn);
    startsOn = parseDate(`${payIn}-01`);
    const slips = await db.payslip.findMany({ where: { employeeId, released: true, month: { gte: month, lte: locked.month } }, orderBy: { month: 'asc' }, select: { month: true, dataEncrypted: true } });
    let total = 0;
    for (const slip of slips) {
      const d = decryptJson<PayslipData>(slip.dataEncrypted);
      // In the month the change starts, only the paid days on or after that date count.
      const paidDays = slip.month === month ? Math.min(d.payableDays, d.calendarDays - effectiveFrom.getUTCDate() + 1) : d.payableDays;
      total += ((structure.monthlyGross - d.monthlyGross) * paidDays) / d.calendarDays;
    }
    total = round2(total);
    if (total < 0) throw fieldError('monthlyGross', 'This is lower than what was paid in months already approved. A backdated reduction is not recovered automatically: use a later date and add a deduction if money is owed.');
    if (total > 0) owed = { amount: total, month: payIn, label: slips.length > 1 ? `Salary arrears, ${monthLabel(slips[0]!.month)} to ${monthLabel(slips.at(-1)!.month)}`.slice(0, 60) : `Salary arrears, ${monthLabel(slips[0]!.month)}` };
  }
  const data = { dataEncrypted: encryptJson(structure), reason: locked ? `${reason} (revised from ${input.effectiveFrom})`.slice(0, 250) : reason, createdById: user.id };
  await db.$transaction(async (tx) => {
    const row = await tx.salaryStructure.upsert({ where: { employeeId_effectiveFrom: { employeeId, effectiveFrom: startsOn } }, update: data, create: { ...data, organizationId: user.organizationId, employeeId, effectiveFrom: startsOn } });
    await log(user, 'salary_set', 'SalaryStructure', row.id, `Set ${employee.fullName}'s salary from ${isoDate(startsOn)}`, { employeeId, reason }, tx);
    if (owed) {
      const adj = await tx.payAdjustment.create({ data: { organizationId: user.organizationId, employeeId, month: owed.month, isEarning: true, label: owed.label, dataEncrypted: encryptJson({ amount: owed.amount, note: `Difference for a revision backdated to ${input.effectiveFrom}. Provident fund and tax on arrears are not recalculated.` }), createdById: user.id } });
      await log(user, 'arrears_added', 'PayAdjustment', adj.id, `Added salary arrears for ${employee.fullName}, paid with ${monthLabel(owed.month)}`, { employeeId }, tx);
    }
  });
  return { ...(await getSalary(user, employeeId)), startsOn: isoDate(startsOn), arrears: owed ? { amount: owed.amount, month: owed.month } : null };
}

// ── Adjustments and loans ──

const amount = z.number().min(1, 'Enter an amount.').max(100_000_000).multipleOf(0.01);
export const adjustmentInput = z.object({ employeeId: z.string().min(1, 'Choose a person.'), month: monthString, isEarning: z.boolean(), label: z.string().trim().min(2, 'Say what this is.').max(60), amount, note: z.string().trim().max(200).optional() });

async function monthOpen(organizationId: string, month: string) {
  const run = await db.payrollRun.findUnique({ where: { organizationId_month: { organizationId, month } }, select: { status: true } });
  if (run && run.status !== 'DRAFT') throw fieldError('month', `Payroll for ${monthLabel(month)} is already ${run.status === 'SUBMITTED' ? 'waiting for approval' : 'approved'}. Use a later month.`);
}

export async function listAdjustments(user: AuthUser) {
  const rows = await db.payAdjustment.findMany({ where: { organizationId: user.organizationId }, orderBy: [{ month: 'desc' }, { createdAt: 'desc' }], take: 200, include: { employee: { select: { id: true, fullName: true, jobTitle: true } } } });
  const name = await userNames(rows.map((r) => r.createdById));
  return rows.map((r) => {
    const d = decryptJson<{ amount: number; note?: string }>(r.dataEncrypted);
    return { id: r.id, month: r.month, isEarning: r.isEarning, label: r.label, amount: d.amount, note: d.note ?? null, status: r.status, by: name(r.createdById), employee: { id: r.employee.id, name: r.employee.fullName, jobTitle: r.employee.jobTitle }, canCancel: r.status === 'OPEN' && r.employeeId !== user.employeeId && can(user.systemRole, 'payroll:prepare') };
  });
}

export async function addAdjustment(user: AuthUser, input: z.infer<typeof adjustmentInput>) {
  notSelf(user, input.employeeId, 'pay adjustments');
  const employee = await employeeInOrg(user, input.employeeId);
  await monthOpen(user.organizationId, input.month);
  const row = await db.payAdjustment.create({ data: { organizationId: user.organizationId, employeeId: employee.id, month: input.month, isEarning: input.isEarning, label: input.label, dataEncrypted: encryptJson({ amount: input.amount, note: input.note }), createdById: user.id } });
  await log(user, 'adjustment_added', 'PayAdjustment', row.id, `Added a one-off ${input.isEarning ? 'earning' : 'deduction'} (${input.label}) for ${employee.fullName}, ${monthLabel(input.month)}`, { employeeId: employee.id });
  return listAdjustments(user);
}

export async function cancelAdjustment(user: AuthUser, id: string) {
  const row = await db.payAdjustment.findFirst({ where: { id, organizationId: user.organizationId }, include: { employee: { select: { fullName: true } } } });
  if (!row) throw notFound('Adjustment');
  notSelf(user, row.employeeId, 'pay adjustments');
  const done = await db.payAdjustment.updateMany({ where: { id, status: 'OPEN' }, data: { status: 'CANCELLED' } });
  if (!done.count) throw conflict('This adjustment has already been paid or cancelled.');
  await log(user, 'adjustment_cancelled', 'PayAdjustment', id, `Cancelled a one-off ${row.isEarning ? 'earning' : 'deduction'} (${row.label}) for ${row.employee.fullName}`, { employeeId: row.employeeId });
  return listAdjustments(user);
}

export interface LoanData { principal: number; emi: number; outstanding: number; repayments: { month: string; amount: number }[]; note?: string }
export const loanInput = z.object({ employeeId: z.string().min(1, 'Choose a person.'), label: z.string().trim().min(2, 'Say what this is.').max(60), principal: amount, emi: amount, startMonth: monthString, note: z.string().trim().max(200).optional() })
  .refine((l) => l.emi <= l.principal, { path: ['emi'], message: 'The monthly repayment cannot be more than the amount.' });

const presentLoan = (r: { id: string; label: string; startMonth: string; status: string; dataEncrypted: string }) => {
  const d = decryptJson<LoanData>(r.dataEncrypted);
  return { id: r.id, label: r.label, startMonth: r.startMonth, status: r.status, principal: d.principal, emi: d.emi, outstanding: d.outstanding, repaid: round2(d.principal - d.outstanding), note: d.note ?? null };
};

export async function listLoans(user: AuthUser) {
  const rows = await db.loan.findMany({ where: { organizationId: user.organizationId }, orderBy: [{ status: 'asc' }, { createdAt: 'desc' }], take: 200, include: { employee: { select: { id: true, fullName: true, jobTitle: true } } } });
  return rows.map((r) => ({ ...presentLoan(r), employee: { id: r.employee.id, name: r.employee.fullName, jobTitle: r.employee.jobTitle }, canCancel: r.status === 'OPEN' && r.employeeId !== user.employeeId && can(user.systemRole, 'payroll:prepare') }));
}

export async function addLoan(user: AuthUser, input: z.infer<typeof loanInput>) {
  notSelf(user, input.employeeId, 'loans');
  const employee = await employeeInOrg(user, input.employeeId);
  const data: LoanData = { principal: input.principal, emi: input.emi, outstanding: input.principal, repayments: [], note: input.note };
  const row = await db.loan.create({ data: { organizationId: user.organizationId, employeeId: employee.id, label: input.label, startMonth: input.startMonth, dataEncrypted: encryptJson(data), createdById: user.id } });
  await log(user, 'loan_added', 'Loan', row.id, `Recorded a loan or advance (${input.label}) for ${employee.fullName}`, { employeeId: employee.id });
  return listLoans(user);
}

/** Stops further deductions, for example when it was repaid outside payroll. What was deducted stays recorded. */
export async function cancelLoan(user: AuthUser, id: string, reason: string) {
  const row = await db.loan.findFirst({ where: { id, organizationId: user.organizationId }, include: { employee: { select: { fullName: true } } } });
  if (!row) throw notFound('Loan');
  notSelf(user, row.employeeId, 'loans');
  const done = await db.loan.updateMany({ where: { id, status: 'OPEN' }, data: { status: 'CANCELLED' } });
  if (!done.count) throw conflict('This loan is already closed.');
  await log(user, 'loan_closed', 'Loan', id, `Stopped deductions for ${row.employee.fullName}'s loan (${row.label})`, { employeeId: row.employeeId, reason });
  return listLoans(user);
}

// ── Calculating a run ──

/** Flags a reviewer should look at. Codes only. */
export type Flag = 'NO_BANK_DETAILS' | 'HIGH_LOP' | 'NET_CHANGE' | 'NEGATIVE_NET' | 'MISSING_CLOCK_OUT' | 'PART_MONTH' | 'ZERO_PAY' | 'SALARY_CHANGED' | 'NO_STATE_RULES' | 'PROOFS_PENDING';

/**
 * Calculates pay for a month. `settlementFor` narrows it to one person's final month for their
 * full-and-final settlement: loans are left out there, because the settlement recovers them in full.
 */
export async function calculate(organizationId: string, month: string, settlementFor?: string) {
  const { start, end, calendarDays } = monthRange(month);
  const [settings, policy, locations, rules] = await Promise.all([loadSettings(organizationId), loadPolicy(organizationId), locationStates(organizationId), rulesFor(organizationId, month)]);
  const monthNumber = Number(month.slice(5));
  const employees = await db.employee.findMany({
    where: { organizationId, status: { not: 'PRE_JOINING' }, joiningDate: { lte: end }, OR: [{ lastWorkingDay: null }, { lastWorkingDay: { gte: start } }], ...(settlementFor ? { id: settlementFor } : {}) },
    select: { id: true, fullName: true, joiningDate: true, lastWorkingDay: true, location: true }, orderBy: { fullName: 'asc' },
  });
  const ids = employees.map((e) => e.id);
  const [structures, unpaidLeave, holidays, attendance, firstAttendance, bank, adjustments, loans, previous, settled] = await Promise.all([
    db.salaryStructure.findMany({ where: { employeeId: { in: ids }, effectiveFrom: { lte: end } }, orderBy: { effectiveFrom: 'asc' } }),
    db.leaveRequest.findMany({ where: { employeeId: { in: ids }, status: 'APPROVED', leaveType: { isPaid: false }, startDate: { lte: end }, endDate: { gte: start } }, select: { employeeId: true, startDate: true, endDate: true, startHalf: true, endHalf: true } }),
    loadHolidays(organizationId, start, end),
    settings.lopFromAbsence ? daysFor(organizationId, employees, start, end, policy) : null,
    // Absences only count from the day attendance was first used; before that, no record means nothing.
    db.attendanceDay.aggregate({ where: { organizationId }, _min: { date: true } }),
    db.employeeDetail.findMany({ where: { employeeId: { in: ids }, kind: 'BANK_ACCOUNT', status: 'VERIFIED' }, select: { employeeId: true } }),
    db.payAdjustment.findMany({ where: { organizationId, month, status: 'OPEN' } }),
    db.loan.findMany({ where: { organizationId, status: 'OPEN', startMonth: { lte: month } }, orderBy: { createdAt: 'asc' } }),
    db.payslip.findMany({ where: { employeeId: { in: ids }, month: { lt: month }, released: true }, orderBy: { month: 'asc' }, select: { employeeId: true, month: true, dataEncrypted: true } }),
    // Anyone whose settlement already pays this month must not be paid for it again here.
    settlementFor ? [] : db.finalSettlement.findMany({ where: { organizationId, salaryMonth: month, status: { in: ['SUBMITTED', 'APPROVED', 'PAID'] } }, select: { employeeId: true } }),
  ]);
  const inSettlement = new Set(settled.map((x) => x.employeeId));
  // The financial year this month belongs to: April to March.
  const fy = financialYear(month);
  const fyMonths = Array.from({ length: 12 }, (_, i) => { const d = new Date(Date.UTC(fy.start.getUTCFullYear(), 3 + i, 1)); return isoDate(d).slice(0, 7); });
  const declarations = await taxInputs(organizationId, month, ids, settings);
  const lineTotal = (lines: { code: string; amount: number }[], code: string) => lines.filter((l) => l.code === code).reduce((n, l) => n + l.amount, 0);
  const trackedFrom = firstAttendance._min.date;
  const hasBank = new Set(bank.map((b) => b.employeeId));
  const lastNet = new Map(previous.map((p) => [p.employeeId, decryptJson<PayslipData>(p.dataEncrypted).net]));

  const slips: { employeeId: string; data: PayslipData; flags: Flag[] }[] = [];
  const statesUsed = new Map<string, Awaited<ReturnType<typeof rulesFor>> extends Map<string, infer R> ? R : never>();
  const skipped: { employeeId: string; name: string; reason: string }[] = [];
  for (const e of employees) {
    if (inSettlement.has(e.id)) {
      skipped.push({ employeeId: e.id, name: e.fullName, reason: 'Paid through their full-and-final settlement' });
      continue;
    }
    const rows = structures.filter((r) => r.employeeId === e.id);
    if (!rows.length) {
      skipped.push({ employeeId: e.id, name: e.fullName, reason: 'No salary is set' });
      continue;
    }
    const DAY = 86_400_000;
    const from = e.joiningDate > start ? e.joiningDate : start;
    const to = e.lastWorkingDay && e.lastWorkingDay < end ? e.lastWorkingDay : end;
    const employedDays = Math.round((to.getTime() - from.getTime()) / DAY) + 1;
    const hol = holidays.forLocation(e.location);
    const days = attendance?.get(e.id)?.filter((d) => trackedFrom && d.date >= trackedFrom) ?? [];
    /** Unpaid days between two dates: unpaid leave, plus absences when the organisation counts them. */
    const unpaidBetween = (a0: Date, b0: Date) => {
      const leave = unpaidLeave.filter((l) => l.employeeId === e.id).reduce((n, l) => {
        const a = l.startDate < a0 ? a0 : l.startDate, b = l.endDate > b0 ? b0 : l.endDate;
        return b < a ? n : n + countLeaveDays({ startDate: a, endDate: b, startHalf: l.startHalf && a.getTime() === l.startDate.getTime(), endHalf: l.endHalf && b.getTime() === l.endDate.getTime() }, policy, hol);
      }, 0);
      const within = days.filter((d) => d.date >= a0 && d.date <= b0);
      return leave + within.filter((d) => d.status === 'ABSENT').length + within.filter((d) => d.status === 'HALF_DAY').length * 0.5;
    };
    // The salary in force when the period starts, then each change inside it. The first salary on record also covers any days before it.
    let first = 0;
    rows.forEach((r, i) => { if (r.effectiveFrom <= from) first = i; });
    const used = rows.slice(first).filter((r, i) => i === 0 || r.effectiveFrom <= to);
    const parts: PayPart[] = used.map((r, i) => {
      const a = i === 0 ? from : r.effectiveFrom;
      const b = used[i + 1] ? new Date(used[i + 1]!.effectiveFrom.getTime() - DAY) : to;
      const covered = Math.max(0, Math.round((b.getTime() - a.getTime()) / DAY) + 1);
      return { structure: readStructure(r), employedDays: covered, lopDays: Math.min(unpaidBetween(a, b), covered) };
    });
    const structure = parts.at(-1)!.structure;
    const stateCode = structure.state ?? locations.get(e.location) ?? null;
    const rule = stateCode ? rules.get(stateCode) : undefined;
    if (rule) statesUsed.set(rule.state, rule);

    // The year so far, for income tax: what earlier payslips paid and deducted, months paid before
    // this system was in use, the months still to come, and what the person has declared.
    const earlier = previous.filter((p) => p.employeeId === e.id && p.month >= fyMonths[0]!).map((p) => ({ month: p.month, d: decryptJson<PayslipData>(p.dataEncrypted) }));
    const soFar = earlier.reduce((n, { d }) => ({
      taxable: n.taxable + d.earnings.filter((l) => l.taxable !== false).reduce((x, l) => x + l.amount, 0), tds: n.tds + lineTotal(d.deductions, 'TDS'),
      basic: n.basic + lineTotal(d.earnings, 'BASIC'), hra: n.hra + lineTotal(d.earnings, 'HRA'), pf: n.pf + lineTotal(d.deductions, 'PF'), pt: n.pt + lineTotal(d.deductions, 'PT'),
    }), { taxable: 0, tds: 0, basic: 0, hra: 0, pf: 0, pt: 0 });
    let assumedMonths = 0, monthsAfter = 0;
    for (const m of fyMonths) {
      const r = monthRange(m);
      if (m < month && !earlier.some((x) => x.month === m)) {
        const a = e.joiningDate > r.start ? e.joiningDate : r.start, b = e.lastWorkingDay && e.lastWorkingDay < r.end ? e.lastWorkingDay : r.end;
        if (b >= a) assumedMonths += (Math.round((b.getTime() - a.getTime()) / DAY) + 1) / r.calendarDays;
      }
      if (m > month && (!e.lastWorkingDay || e.lastWorkingDay >= r.start)) monthsAfter += 1;
    }
    const declared = declarations.get(e.id);
    const tax = {
      regime: declared?.regime ?? settings.defaultRegime, monthsAfter, assumedMonths, declared: declared?.declared ?? NOTHING_DECLARED,
      soFar: { ...soFar, taxable: soFar.taxable + (declared?.previous.income ?? 0), tds: soFar.tds + (declared?.previous.tds ?? 0) },
    };

    const data: PayslipData = computePayslip({
      structure, settings, calendarDays, employedDays, lopDays: parts.reduce((n, p) => n + p.lopDays, 0), parts, month: monthNumber, stateRules: rule?.data ?? null,
      adjustments: adjustments.filter((a) => a.employeeId === e.id).map((a) => { const d = decryptJson<{ amount: number; taxable?: boolean }>(a.dataEncrypted); return { label: a.label, isEarning: a.isEarning, amount: d.amount, taxable: d.taxable }; }),
      tax,
      loans: settlementFor ? [] : loans.filter((l) => l.employeeId === e.id).map((l) => { const d = decryptJson<LoanData>(l.dataEncrypted); return { id: l.id, label: l.label, emi: d.emi, outstanding: d.outstanding }; }),
    });
    data.state = stateCode;
    const flags: Flag[] = [];
    if (!hasBank.has(e.id)) flags.push('NO_BANK_DETAILS');
    if (data.net < 0) flags.push('NEGATIVE_NET');
    if (data.net === 0) flags.push('ZERO_PAY');
    if (data.lopDays > 5) flags.push('HIGH_LOP');
    if (employedDays < calendarDays) flags.push('PART_MONTH');
    if (parts.length > 1) flags.push('SALARY_CHANGED');
    if (declared?.waiting && structure.tds) flags.push('PROOFS_PENDING');
    // Professional tax applies to them, but nothing says which state's.
    if (structure.pt && !rule) flags.push('NO_STATE_RULES');
    if (days.some((d) => d.status === 'MISSING_OUT')) flags.push('MISSING_CLOCK_OUT');
    const before = lastNet.get(e.id);
    if (before && Math.abs(data.net - before) > before * 0.2) flags.push('NET_CHANGE');
    slips.push({ employeeId: e.id, data, flags });
  }
  const sum = (pick: (d: PayslipData) => number) => round2(slips.reduce((n, s) => n + pick(s.data), 0));
  // Kept with the run, so a payslip can always be traced to the rules it was calculated with.
  const stateRules = Object.fromEntries([...statesUsed].map(([code, r]) => [code, { ruleId: r.id, effectiveFrom: r.effectiveFrom, confirmed: r.confirmed, data: r.data }]));
  return { settings: { ...settings, stateRules }, slips, skipped, totals: { headcount: slips.length, totalGross: sum((d) => d.gross), totalDeductions: sum((d) => d.totalDeductions), totalNet: sum((d) => d.net), employerCost: sum((d) => d.employerCost) } };
}

async function writeSlips(tx: Tx, organizationId: string, runId: string, month: string, slips: Awaited<ReturnType<typeof calculate>>['slips']) {
  await tx.payslip.deleteMany({ where: { runId } });
  if (slips.length) await tx.payslip.createMany({ data: slips.map((s) => ({ organizationId, runId, employeeId: s.employeeId, month, payableDays: s.data.payableDays, lopDays: s.data.lopDays, dataEncrypted: encryptJson(s.data), flags: s.flags })) });
}

export async function createRun(user: AuthUser, month: string) {
  const today = localDate((await loadPolicy(user.organizationId)).timezone);
  if (month > isoDate(today).slice(0, 7)) throw fieldError('month', 'This month has not started yet.');
  if (await db.payrollRun.findUnique({ where: { organizationId_month: { organizationId: user.organizationId, month } }, select: { id: true } })) throw fieldError('month', `There is already a payroll run for ${monthLabel(month)}.`);
  const c = await calculate(user.organizationId, month);
  const run = await db.$transaction(async (tx) => {
    const created = await tx.payrollRun.create({ data: { organizationId: user.organizationId, month, ...c.totals, settings: c.settings, skipped: c.skipped, preparedById: user.id } });
    await writeSlips(tx, user.organizationId, created.id, month, c.slips);
    await log(user, 'run_created', 'PayrollRun', created.id, `Calculated payroll for ${monthLabel(month)} (${c.totals.headcount} people)`, undefined, tx);
    return created;
  });
  return getRun(user, run.id);
}

async function runOf(user: AuthUser, id: string) {
  const run = await db.payrollRun.findFirst({ where: { id, organizationId: user.organizationId } });
  if (!run) throw notFound('Payroll run');
  return run;
}

/** Recalculates a draft from current salaries, attendance, leave, adjustments and loans. */
export async function recalculateRun(user: AuthUser, id: string) {
  const run = await runOf(user, id);
  if (run.status !== 'DRAFT') throw conflict('Only a draft can be recalculated.');
  const c = await calculate(user.organizationId, run.month);
  await db.$transaction(async (tx) => {
    const done = await tx.payrollRun.updateMany({ where: { id, status: 'DRAFT' }, data: { ...c.totals, settings: c.settings, skipped: c.skipped, preparedById: user.id, computedAt: new Date() } });
    if (!done.count) throw conflict('Only a draft can be recalculated.');
    await writeSlips(tx, user.organizationId, id, run.month, c.slips);
    await log(user, 'run_recalculated', 'PayrollRun', id, `Recalculated payroll for ${monthLabel(run.month)}`, undefined, tx);
  });
  return getRun(user, id);
}

export async function deleteRun(user: AuthUser, id: string) {
  const run = await runOf(user, id);
  const done = await db.payrollRun.deleteMany({ where: { id, status: 'DRAFT' } });
  if (!done.count) throw conflict('Only a draft can be discarded.');
  await log(user, 'run_discarded', 'PayrollRun', id, `Discarded the draft payroll for ${monthLabel(run.month)}`);
}

export async function submitRun(user: AuthUser, id: string) {
  const run = await runOf(user, id);
  if (run.status !== 'DRAFT') throw conflict(`This run is already ${run.status.toLowerCase()}.`);
  const slips = await db.payslip.findMany({ where: { runId: id }, select: { flags: true, employeeId: true } });
  if (!slips.length) throw conflict('Nobody is in this run. Set salaries first, then recalculate.');
  const settledNow = await db.finalSettlement.count({ where: { organizationId: user.organizationId, salaryMonth: run.month, status: { in: ['SUBMITTED', 'APPROVED', 'PAID'] }, employeeId: { in: slips.map((s) => s.employeeId) } } });
  if (settledNow) throw conflict('Someone in this run is now being paid through their full-and-final settlement. Recalculate before submitting.');
  const negative = slips.filter((s) => s.flags.includes('NEGATIVE_NET')).length;
  if (negative) throw conflict(`${negative} ${negative === 1 ? 'person has' : 'people have'} deductions larger than their pay. Fix that before submitting.`);
  const done = await db.payrollRun.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'SUBMITTED', submittedAt: new Date(), preparedById: user.id, decisionNote: null } });
  if (!done.count) throw conflict('This run was changed by someone else. Reload and try again.');
  await log(user, 'run_submitted', 'PayrollRun', id, `Submitted payroll for ${monthLabel(run.month)} for approval`);
  // Whoever can approve, except the person who just submitted it.
  const approvers = await db.user.findMany({ where: { organizationId: user.organizationId, isActive: true, systemRole: 'ADMIN', id: { not: user.id } }, select: { id: true } });
  await notify(user.organizationId, approvers.map((a) => ({ userId: a.id, type: 'PAYROLL_APPROVAL' as const, title: `Payroll for ${monthLabel(run.month)} needs approval`, body: `Prepared by ${user.name}. ${run.headcount} people.`, link: `/payroll/runs/${id}` })));
  return getRun(user, id);
}

/** Takes a submitted run back to a draft, before anyone has decided it. For a mistake, or when the submitter is the only approver. */
export async function withdrawRun(user: AuthUser, id: string) {
  const run = await runOf(user, id);
  const done = await db.payrollRun.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: 'DRAFT', submittedAt: null } });
  if (!done.count) throw conflict(run.status === 'DRAFT' ? 'This run has not been submitted.' : 'This run was already approved and cannot be withdrawn.');
  await log(user, 'run_withdrawn', 'PayrollRun', id, `Withdrew payroll for ${monthLabel(run.month)} from approval`);
  return getRun(user, id);
}

export const runDecision = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(500).optional() });

export async function decideRun(user: AuthUser, id: string, input: z.infer<typeof runDecision>) {
  const run = await runOf(user, id);
  if (run.status !== 'SUBMITTED') throw conflict(run.status === 'DRAFT' ? 'This run has not been submitted.' : 'This run was already approved.');
  if (run.preparedById === user.id) throw forbidden('You prepared this run, so someone else must approve it.');
  if (input.decision === 'REJECT' && (input.note?.length ?? 0) < 5) throw fieldError('note', 'Say what needs changing.');

  if (input.decision === 'REJECT') {
    const done = await db.payrollRun.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: 'DRAFT', decisionNote: input.note, submittedAt: null } });
    if (!done.count) throw conflict('This run was changed by someone else. Reload and try again.');
    await log(user, 'run_returned', 'PayrollRun', id, `Sent payroll for ${monthLabel(run.month)} back to be corrected`);
    if (run.preparedById) await notify(user.organizationId, [{ userId: run.preparedById, type: 'PAYROLL_APPROVAL', title: `Payroll for ${monthLabel(run.month)} was sent back`, body: `${user.name}: ${input.note}`, link: `/payroll/runs/${id}` }]);
    return getRun(user, id);
  }

  // Approval is the one moment payroll has side effects, and they happen together or not at all.
  await db.$transaction(async (tx) => {
    const done = await tx.payrollRun.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: 'APPROVED', approvedById: user.id, approvedAt: new Date(), decisionNote: input.note || null } });
    if (!done.count) throw conflict('This run was changed by someone else. Reload and try again.');
    const slips = await tx.payslip.findMany({ where: { runId: id }, select: { employeeId: true, dataEncrypted: true } });
    const repayments = slips.flatMap((s) => decryptJson<PayslipData>(s.dataEncrypted).loanRepayments);
    for (const r of repayments) {
      const loan = await tx.loan.findUniqueOrThrow({ where: { id: r.loanId } });
      const d = decryptJson<LoanData>(loan.dataEncrypted);
      const outstanding = round2(Math.max(0, d.outstanding - r.amount));
      await tx.loan.update({ where: { id: loan.id }, data: { dataEncrypted: encryptJson({ ...d, outstanding, repayments: [...d.repayments, { month: run.month, amount: r.amount }] }), status: outstanding === 0 ? 'APPLIED' : loan.status } });
    }
    await tx.payAdjustment.updateMany({ where: { organizationId: user.organizationId, month: run.month, status: 'OPEN', employeeId: { in: slips.map((s) => s.employeeId) } }, data: { status: 'APPLIED', runId: id } });
    await tx.payslip.updateMany({ where: { runId: id }, data: { released: true } });
    await log(user, 'run_approved', 'PayrollRun', id, `Approved payroll for ${monthLabel(run.month)}`, undefined, tx);
    const users = await tx.user.findMany({ where: { employeeId: { in: slips.map((s) => s.employeeId) }, isActive: true }, select: { id: true } });
    await notify(user.organizationId, users.map((u) => ({ userId: u.id, type: 'PAYSLIP_AVAILABLE' as const, title: `Your payslip for ${monthLabel(run.month)} is ready`, link: '/pay', dedupeKey: `payslip:${id}:${u.id}` })), tx);
  }, { timeout: 30_000 });
  return getRun(user, id);
}

/** Records that the bank transfer was made. NEXORA does not make it. */
export async function markPaid(user: AuthUser, id: string, reference: string) {
  const run = await runOf(user, id);
  const done = await db.payrollRun.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'PAID', paidById: user.id, paidAt: new Date(), paymentReference: reference } });
  if (!done.count) throw conflict(run.status === 'PAID' ? 'This run is already recorded as paid.' : 'Only an approved run can be recorded as paid.');
  await log(user, 'run_paid', 'PayrollRun', id, `Recorded payroll for ${monthLabel(run.month)} as paid`, { reference });
  return getRun(user, id);
}

// ── Reading ──

export async function listRuns(user: AuthUser) {
  const today = localDate((await loadPolicy(user.organizationId)).timezone);
  const rows = await db.payrollRun.findMany({ where: { organizationId: user.organizationId }, orderBy: { month: 'desc' }, take: 36 });
  const name = await userNames(rows.flatMap((r) => [r.preparedById, r.approvedById]));
  return {
    currentMonth: isoDate(today).slice(0, 7), canPrepare: can(user.systemRole, 'payroll:prepare'), canApprove: can(user.systemRole, 'payroll:approve'),
    items: rows.map((r) => ({ id: r.id, month: r.month, status: r.status, headcount: r.headcount, totalNet: Number(r.totalNet), totalGross: Number(r.totalGross), employerCost: Number(r.employerCost), preparedBy: name(r.preparedById), approvedBy: name(r.approvedById), isDemo: r.isDemo })),
  };
}

export async function getRun(user: AuthUser, id: string) {
  const run = await runOf(user, id);
  const slips = await db.payslip.findMany({ where: { runId: id }, include: { employee: { select: { id: true, fullName: true, jobTitle: true, department: { select: { name: true } } } } } });
  const name = await userNames([run.preparedById, run.approvedById, run.paidById]);
  await log(user, 'run_viewed', 'PayrollRun', id, `${user.name} viewed payroll for ${monthLabel(run.month)}`);
  const prepare = can(user.systemRole, 'payroll:prepare');
  return {
    id: run.id, month: run.month, status: run.status, headcount: run.headcount, isDemo: run.isDemo,
    totals: { gross: Number(run.totalGross), deductions: Number(run.totalDeductions), net: Number(run.totalNet), employerCost: Number(run.employerCost) },
    skipped: run.skipped as { employeeId: string; name: string; reason: string }[],
    // States whose rules nobody had confirmed for this financial year when the run was calculated.
    unconfirmedStates: Object.entries(((run.settings as { stateRules?: Record<string, { confirmed: boolean }> } | null)?.stateRules) ?? {}).filter(([, r]) => !r.confirmed).map(([code]) => ({ code, name: STATES[code] ?? code })),
    preparedBy: name(run.preparedById), computedAt: run.computedAt, submittedAt: run.submittedAt, approvedBy: name(run.approvedById), approvedAt: run.approvedAt, decisionNote: run.decisionNote,
    paidBy: name(run.paidById), paidAt: run.paidAt, paymentReference: run.paymentReference,
    payslips: slips.map((s) => {
      const d = decryptJson<PayslipData>(s.dataEncrypted);
      return { id: s.id, employee: { id: s.employee.id, name: s.employee.fullName, jobTitle: s.employee.jobTitle, department: s.employee.department?.name ?? null }, payableDays: Number(s.payableDays), lopDays: Number(s.lopDays), gross: d.gross, deductions: d.totalDeductions, net: d.net, flags: s.flags };
    }).sort((a, b) => a.employee.name.localeCompare(b.employee.name)),
    can: {
      recalculate: prepare && run.status === 'DRAFT',
      submit: prepare && run.status === 'DRAFT',
      discard: prepare && run.status === 'DRAFT',
      // Shown as unavailable, with the reason, to the person who prepared it.
      decide: can(user.systemRole, 'payroll:approve') && run.status === 'SUBMITTED' && run.preparedById !== user.id,
      preparedByYou: run.status === 'SUBMITTED' && run.preparedById === user.id,
      withdraw: prepare && run.status === 'SUBMITTED',
      markPaid: prepare && run.status === 'APPROVED',
    },
  };
}

/** One payslip. Your own once it is released; anyone's with `payroll:view` (and that view is recorded). */
export async function getPayslip(user: AuthUser, id: string) {
  const slip = await db.payslip.findFirst({
    where: { id, organizationId: user.organizationId },
    include: { run: { select: { status: true, paidAt: true } }, employee: { select: { id: true, fullName: true, employeeCode: true, jobTitle: true, joiningDate: true, location: true, department: { select: { name: true } } } }, organization: { select: { name: true } } },
  });
  const own = !!slip && slip.employeeId === user.employeeId;
  if (!slip || !((own && slip.released) || can(user.systemRole, 'payroll:view'))) throw notFound('Payslip');
  if (!own) await log(user, 'payslip_viewed', 'Payslip', id, `${user.name} viewed ${slip.employee.fullName}'s payslip for ${monthLabel(slip.month)}`, { employeeId: slip.employeeId });
  return {
    id: slip.id, month: slip.month, released: slip.released, runStatus: slip.run.status, paidAt: slip.run.paidAt, organization: slip.organization.name,
    employee: { id: slip.employee.id, name: slip.employee.fullName, code: slip.employee.employeeCode, jobTitle: slip.employee.jobTitle, department: slip.employee.department?.name ?? null, location: slip.employee.location, joiningDate: slip.employee.joiningDate },
    ...decryptJson<PayslipData>(slip.dataEncrypted),
  };
}

/** The "My pay" page: your salary, your released payslips, your loans. */
export async function myPay(user: AuthUser) {
  if (!user.employeeId) return { linked: false as const };
  const [salary, slips, loans] = await Promise.all([
    getSalary(user, user.employeeId),
    db.payslip.findMany({ where: { employeeId: user.employeeId, released: true }, orderBy: { month: 'desc' }, take: 36, include: { run: { select: { status: true } } } }),
    db.loan.findMany({ where: { employeeId: user.employeeId, status: { not: 'CANCELLED' } }, orderBy: { createdAt: 'desc' } }),
  ]);
  return {
    linked: true as const,
    salary: salary.current,
    payslips: slips.map((s) => { const d = decryptJson<PayslipData>(s.dataEncrypted); return { id: s.id, month: s.month, net: d.net, gross: d.gross, payableDays: Number(s.payableDays), lopDays: Number(s.lopDays), paid: s.run.status === 'PAID' }; }),
    loans: loans.map(presentLoan),
  };
}
