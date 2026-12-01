import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { requirePermission } from '../../shared/auth.js';
import { decryptJson, encryptJson } from '../../shared/crypto.js';
import { db } from '../../shared/db.js';
import { conflict, forbidden, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { localDate } from '../../shared/tz.js';
import { balancesFor, ensureAccruals } from '../leave/service.js';
import { notify } from '../notifications/service.js';
import { grantsFor, isoDate, round2 as roundDays } from '../time/calc.js';
import { loadPolicy } from '../time/policy.js';
import { calculate, fieldError, loadSettings, log, monthLabel, notSelf, readStructure, structuresAt, userNames, type LoanData } from './service.js';
import { computeSettlement, settlementInputs, type SettlementData, type SettlementInputs } from './settlement-calc.js';

/**
 * Full-and-final settlement.
 *
 * Prepared by payroll once someone has a last working day, approved by a
 * different person, then recorded as paid. Like a payroll run, nothing else
 * changes until approval: only then are loans closed, the encashed leave taken
 * off the balance and the month's adjustments used up.
 *
 * It pays the final month's salary unless a payroll run already did, and from
 * the moment it is submitted the regular run leaves that person out of that
 * month, so nobody is paid for the same days twice.
 */

type SettlementFlag = 'BEFORE_LAST_DAY' | 'ASSETS_NOT_RETURNED' | 'NO_BANK_DETAILS' | 'EMPLOYEE_OWES' | 'NO_SALARY_MONTH';
const read = (row: { dataEncrypted: string }) => decryptJson<SettlementData>(row.dataEncrypted);

async function leaver(user: AuthUser, employeeId: string) {
  const e = await db.employee.findFirst({ where: { id: employeeId, organizationId: user.organizationId }, select: { id: true, fullName: true, employeeCode: true, jobTitle: true, joiningDate: true, lastWorkingDay: true, status: true, location: true, department: { select: { name: true } } } });
  if (!e) throw notFound('Employee');
  return e;
}

/** Gathers the facts as they stand now and works out the settlement. Reads only. */
async function work(organizationId: string, e: Awaited<ReturnType<typeof leaver>>, inputs: SettlementInputs) {
  const lastWorkingDay = e.lastWorkingDay!;
  const month = isoDate(lastWorkingDay).slice(0, 7);
  const [settings, policy, structures, paid, loans, assets, bank, leaveTypes] = await Promise.all([
    loadSettings(organizationId),
    loadPolicy(organizationId),
    structuresAt([e.id], lastWorkingDay),
    // Released means approved: that month's salary has already been dealt with.
    db.payslip.findFirst({ where: { employeeId: e.id, month, released: true }, select: { id: true } }),
    db.loan.findMany({ where: { employeeId: e.id, status: 'OPEN' }, orderBy: { createdAt: 'asc' } }),
    db.asset.findMany({ where: { employeeId: e.id, status: 'ASSIGNED' }, select: { name: true } }),
    db.employeeDetail.findFirst({ where: { employeeId: e.id, kind: 'BANK_ACCOUNT', status: 'VERIFIED' }, select: { id: true } }),
    db.leaveType.findMany({ where: { organizationId, isActive: true, tracksBalance: true, encashable: true }, select: { id: true, annualDays: true, accrual: true } }),
  ]);
  const row = structures.get(e.id);
  if (!row) throw conflict(`${e.fullName} has no salary on record. Set it first.`);
  const salary = paid ? null : ((await calculate(organizationId, month, e.id)).slips[0]?.data ?? null);
  // Leave for the types the organisation pays out: today's balance, plus what will still accrue by the
  // last working day. The future part is worked out here, not written to the ledger ahead of time.
  const today = localDate(policy.timezone);
  const asOf = lastWorkingDay < today ? lastWorkingDay : today;
  await ensureAccruals(organizationId, [e.id], asOf);
  const balances = (await balancesFor(organizationId, [e.id], asOf.getUTCFullYear())).get(e.id) ?? [];
  const stillToAccrue = (t: (typeof leaveTypes)[number]) => {
    const rule = { annualDays: Number(t.annualDays), accrual: t.accrual };
    const total = (until: Date, year: number) => grantsFor(rule, year, e.joiningDate, until).reduce((n, g) => n + g.days, 0);
    let days = -total(asOf, asOf.getUTCFullYear());
    for (let y = asOf.getUTCFullYear(); y <= lastWorkingDay.getUTCFullYear(); y++) days += total(lastWorkingDay, y);
    return Math.max(0, days);
  };
  const leave = leaveTypes.map((t) => {
    const b = balances.find((x) => x.leaveTypeId === t.id);
    return { leaveTypeId: t.id, name: b?.name ?? 'Leave', days: roundDays((b?.balance ?? 0) + stillToAccrue(t)) };
  }).filter((l) => l.days > 0);

  const data = computeSettlement({
    structure: readStructure(row), settings, inputs, salaryMonth: salary ? month : null, salary, leave,
    joiningDate: e.joiningDate, lastWorkingDay,
    loans: loans.map((l) => ({ id: l.id, label: l.label, outstanding: decryptJson<LoanData>(l.dataEncrypted).outstanding })),
    assetsHeld: assets.map((a) => a.name),
  });
  const flags: SettlementFlag[] = [];
  if (lastWorkingDay > localDate(policy.timezone)) flags.push('BEFORE_LAST_DAY');
  if (assets.length) flags.push('ASSETS_NOT_RETURNED');
  if (!bank) flags.push('NO_BANK_DETAILS');
  if (data.net < 0) flags.push('EMPLOYEE_OWES');
  if (!salary) flags.push('NO_SALARY_MONTH');
  return { data, flags, salaryMonth: salary ? month : null, lastWorkingDay };
}

async function settlementOf(user: AuthUser, id: string) {
  const row = await db.finalSettlement.findFirst({ where: { id, organizationId: user.organizationId } });
  if (!row) throw notFound('Settlement');
  return row;
}

async function present(user: AuthUser, id: string) {
  const row = await settlementOf(user, id);
  const e = await leaver(user, row.employeeId);
  const name = await userNames([row.preparedById, row.approvedById, row.paidById]);
  const prepare = can(user.systemRole, 'payroll:prepare') && user.employeeId !== row.employeeId;
  const organization = await db.organization.findUniqueOrThrow({ where: { id: user.organizationId }, select: { name: true } });
  return {
    id: row.id, status: row.status, flags: row.flags, lastWorkingDay: row.lastWorkingDay, salaryMonth: row.salaryMonth, organization: organization.name,
    // If the last day moved after this was worked out, the figures are stale.
    stale: !e.lastWorkingDay || e.lastWorkingDay.getTime() !== row.lastWorkingDay.getTime(),
    employee: { id: e.id, name: e.fullName, code: e.employeeCode, jobTitle: e.jobTitle, department: e.department?.name ?? null, location: e.location, joiningDate: e.joiningDate },
    ...read(row),
    preparedBy: name(row.preparedById), computedAt: row.computedAt, submittedAt: row.submittedAt, approvedBy: name(row.approvedById), approvedAt: row.approvedAt, decisionNote: row.decisionNote,
    paidBy: name(row.paidById), paidAt: row.paidAt, paymentReference: row.paymentReference,
    can: {
      edit: prepare && row.status === 'DRAFT',
      submit: prepare && row.status === 'DRAFT',
      discard: prepare && row.status === 'DRAFT',
      withdraw: prepare && row.status === 'SUBMITTED',
      decide: can(user.systemRole, 'payroll:approve') && row.status === 'SUBMITTED' && row.preparedById !== user.id && user.employeeId !== row.employeeId,
      preparedByYou: row.status === 'SUBMITTED' && row.preparedById === user.id,
      markPaid: prepare && row.status === 'APPROVED',
    },
  };
}

/** People who are leaving or have left, with where their settlement stands. */
export async function listSettlements(user: AuthUser) {
  const people = await db.employee.findMany({
    where: { organizationId: user.organizationId, lastWorkingDay: { not: null }, status: { in: ['ON_NOTICE', 'DEPARTED'] } },
    select: { id: true, fullName: true, jobTitle: true, lastWorkingDay: true, status: true, department: { select: { name: true } }, finalSettlement: { select: { id: true, status: true, flags: true } } },
    orderBy: { lastWorkingDay: 'asc' }, take: 200,
  });
  return {
    canPrepare: can(user.systemRole, 'payroll:prepare'),
    items: people.map((p) => ({
      employee: { id: p.id, name: p.fullName, jobTitle: p.jobTitle, department: p.department?.name ?? null },
      lastWorkingDay: p.lastWorkingDay, hasLeft: p.status === 'DEPARTED',
      settlement: p.finalSettlement, isSelf: p.id === user.employeeId,
    })),
  };
}

export async function startSettlement(user: AuthUser, employeeId: string) {
  notSelf(user, employeeId, 'settlement');
  const e = await leaver(user, employeeId);
  if (!e.lastWorkingDay) throw conflict(`${e.fullName} has no last working day. It is set when their offboarding is created.`);
  if (await db.finalSettlement.findUnique({ where: { employeeId }, select: { id: true } })) throw conflict(`${e.fullName} already has a settlement.`);
  const w = await work(user.organizationId, e, settlementInputs.parse({}));
  const row = await db.finalSettlement.create({ data: { organizationId: user.organizationId, employeeId, lastWorkingDay: w.lastWorkingDay, salaryMonth: w.salaryMonth, dataEncrypted: encryptJson(w.data), flags: w.flags, preparedById: user.id } });
  await log(user, 'settlement_started', 'FinalSettlement', row.id, `Started ${e.fullName}'s full-and-final settlement`, { employeeId });
  return present(user, row.id);
}

/** Saves the manual inputs (or keeps them) and works everything out again from current records. */
export async function recalculateSettlement(user: AuthUser, id: string, inputs?: SettlementInputs) {
  const row = await settlementOf(user, id);
  notSelf(user, row.employeeId, 'settlement');
  if (row.status !== 'DRAFT') throw conflict('Only a draft can be changed.');
  const e = await leaver(user, row.employeeId);
  if (!e.lastWorkingDay) throw conflict(`${e.fullName} no longer has a last working day. Discard this settlement.`);
  const w = await work(user.organizationId, e, inputs ?? read(row).inputs);
  const done = await db.finalSettlement.updateMany({ where: { id, status: 'DRAFT' }, data: { lastWorkingDay: w.lastWorkingDay, salaryMonth: w.salaryMonth, dataEncrypted: encryptJson(w.data), flags: w.flags, preparedById: user.id, computedAt: new Date() } });
  if (!done.count) throw conflict('Only a draft can be changed.');
  await log(user, 'settlement_recalculated', 'FinalSettlement', id, `Recalculated ${e.fullName}'s full-and-final settlement`, { employeeId: e.id });
  return present(user, id);
}

export async function discardSettlement(user: AuthUser, id: string) {
  const row = await settlementOf(user, id);
  notSelf(user, row.employeeId, 'settlement');
  const done = await db.finalSettlement.deleteMany({ where: { id, status: 'DRAFT' } });
  if (!done.count) throw conflict('Only a draft can be discarded.');
  await log(user, 'settlement_discarded', 'FinalSettlement', id, 'Discarded a draft full-and-final settlement', { employeeId: row.employeeId });
}

export async function submitSettlement(user: AuthUser, id: string) {
  const row = await settlementOf(user, id);
  notSelf(user, row.employeeId, 'settlement');
  if (row.status !== 'DRAFT') throw conflict(`This settlement is already ${row.status.toLowerCase()}.`);
  const e = await leaver(user, row.employeeId);
  if (!e.lastWorkingDay || e.lastWorkingDay.getTime() !== row.lastWorkingDay.getTime()) throw conflict('The last working day has changed since this was calculated. Recalculate first.');
  if (row.salaryMonth) {
    // The regular run must not be about to pay the same month.
    const run = await db.payrollRun.findUnique({ where: { organizationId_month: { organizationId: user.organizationId, month: row.salaryMonth } }, select: { status: true, payslips: { where: { employeeId: row.employeeId }, select: { id: true } } } });
    if (run && run.payslips.length && run.status === 'SUBMITTED') throw conflict(`Payroll for ${monthLabel(row.salaryMonth)} includes ${e.fullName} and is waiting for approval. Decide or withdraw that run first.`);
    if (run && run.payslips.length && run.status !== 'DRAFT') throw conflict(`Payroll for ${monthLabel(row.salaryMonth)} has already paid ${e.fullName}. Recalculate this settlement.`);
  }
  const done = await db.finalSettlement.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'SUBMITTED', submittedAt: new Date(), preparedById: user.id, decisionNote: null } });
  if (!done.count) throw conflict('This settlement was changed by someone else. Reload and try again.');
  await log(user, 'settlement_submitted', 'FinalSettlement', id, `Submitted ${e.fullName}'s full-and-final settlement for approval`, { employeeId: e.id });
  const approvers = await db.user.findMany({ where: { organizationId: user.organizationId, isActive: true, systemRole: 'ADMIN', id: { not: user.id }, NOT: { employeeId: e.id } }, select: { id: true } });
  await notify(user.organizationId, approvers.map((a) => ({ userId: a.id, type: 'PAYROLL_APPROVAL' as const, title: `${e.fullName}'s final settlement needs approval`, body: `Prepared by ${user.name}.`, link: `/payroll/settlements/${id}` })));
  return present(user, id);
}

export async function withdrawSettlement(user: AuthUser, id: string) {
  const row = await settlementOf(user, id);
  const done = await db.finalSettlement.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: 'DRAFT', submittedAt: null } });
  if (!done.count) throw conflict(row.status === 'DRAFT' ? 'This settlement has not been submitted.' : 'This settlement was already approved and cannot be withdrawn.');
  await log(user, 'settlement_withdrawn', 'FinalSettlement', id, 'Withdrew a full-and-final settlement from approval', { employeeId: row.employeeId });
  return present(user, id);
}

const decision = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(500).optional() });

export async function decideSettlement(user: AuthUser, id: string, input: z.infer<typeof decision>) {
  const row = await settlementOf(user, id);
  if (row.status !== 'SUBMITTED') throw conflict(row.status === 'DRAFT' ? 'This settlement has not been submitted.' : 'This settlement was already approved.');
  if (row.preparedById === user.id) throw forbidden('You prepared this settlement, so someone else must approve it.');
  notSelf(user, row.employeeId, 'settlement');
  if (input.decision === 'REJECT' && (input.note?.length ?? 0) < 5) throw fieldError('note', 'Say what needs changing.');
  const e = await leaver(user, row.employeeId);

  if (input.decision === 'REJECT') {
    const done = await db.finalSettlement.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: 'DRAFT', decisionNote: input.note, submittedAt: null } });
    if (!done.count) throw conflict('This settlement was changed by someone else. Reload and try again.');
    await log(user, 'settlement_returned', 'FinalSettlement', id, `Sent ${e.fullName}'s full-and-final settlement back to be corrected`, { employeeId: e.id });
    if (row.preparedById) await notify(user.organizationId, [{ userId: row.preparedById, type: 'PAYROLL_APPROVAL', title: `${e.fullName}'s final settlement was sent back`, body: `${user.name}: ${input.note}`, link: `/payroll/settlements/${id}` }]);
    return present(user, id);
  }

  const data = read(row);
  // The settlement pays out leave accrued up to the last day, so those grants are issued now.
  // Taking the paid-out days off then leaves the balance at exactly zero.
  if (data.encashed.length) await ensureAccruals(user.organizationId, [row.employeeId], row.lastWorkingDay);
  await db.$transaction(async (tx) => {
    const done = await tx.finalSettlement.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: 'APPROVED', approvedById: user.id, approvedAt: new Date(), decisionNote: input.note || null } });
    if (!done.count) throw conflict('This settlement was changed by someone else. Reload and try again.');
    if (row.salaryMonth && (await tx.payslip.findFirst({ where: { employeeId: row.employeeId, month: row.salaryMonth, released: true }, select: { id: true } }))) throw conflict(`Payroll for ${monthLabel(row.salaryMonth)} has paid ${e.fullName} since this was calculated. Send it back and recalculate.`);
    // Loans are cleared by the amount recovered here.
    for (const r of data.loanRepayments) {
      const loan = await tx.loan.findUniqueOrThrow({ where: { id: r.loanId } });
      const d = decryptJson<LoanData>(loan.dataEncrypted);
      const outstanding = Math.max(0, Math.round((d.outstanding - r.amount) * 100) / 100);
      await tx.loan.update({ where: { id: loan.id }, data: { dataEncrypted: encryptJson({ ...d, outstanding, repayments: [...d.repayments, { month: 'settlement', amount: r.amount }] }), status: outstanding === 0 ? 'APPLIED' : loan.status } });
    }
    // Leave that was paid out comes off the balance, as an explained ledger entry.
    for (const l of data.encashed) {
      await tx.leaveLedgerEntry.create({ data: { organizationId: user.organizationId, employeeId: row.employeeId, leaveTypeId: l.leaveTypeId, year: row.lastWorkingDay.getUTCFullYear(), kind: 'ADJUSTMENT', days: -l.days, note: 'Paid out in the full-and-final settlement', actorId: user.id, dedupeKey: `settlement:${id}:${l.leaveTypeId}` } });
    }
    if (row.salaryMonth) await tx.payAdjustment.updateMany({ where: { employeeId: row.employeeId, month: row.salaryMonth, status: 'OPEN' }, data: { status: 'APPLIED' } });
    await log(user, 'settlement_approved', 'FinalSettlement', id, `Approved ${e.fullName}'s full-and-final settlement`, { employeeId: e.id }, tx);
    const recipient = await tx.user.findFirst({ where: { employeeId: e.id, isActive: true }, select: { id: true } });
    await notify(user.organizationId, [recipient ? { userId: recipient.id, type: 'PAYSLIP_AVAILABLE', title: 'Your full-and-final settlement is ready', link: '/pay/settlement', dedupeKey: `settlement:${id}` } : null], tx);
  });
  return present(user, id);
}

export async function markSettlementPaid(user: AuthUser, id: string, reference: string) {
  const row = await settlementOf(user, id);
  notSelf(user, row.employeeId, 'settlement');
  const done = await db.finalSettlement.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'PAID', paidById: user.id, paidAt: new Date(), paymentReference: reference } });
  if (!done.count) throw conflict(row.status === 'PAID' ? 'This settlement is already recorded as paid.' : 'Only an approved settlement can be recorded as paid.');
  await log(user, 'settlement_paid', 'FinalSettlement', id, 'Recorded a full-and-final settlement as paid', { employeeId: row.employeeId, reference });
  return present(user, id);
}

export async function getSettlement(user: AuthUser, id: string) {
  const view = await present(user, id);
  await log(user, 'settlement_viewed', 'FinalSettlement', id, `${user.name} viewed ${view.employee.name}'s full-and-final settlement`, { employeeId: view.employee.id });
  return view;
}

/** Your own settlement, once it is approved. Null before that. */
export async function mySettlement(user: AuthUser) {
  if (!user.employeeId) return null;
  const row = await db.finalSettlement.findUnique({ where: { employeeId: user.employeeId }, select: { id: true, status: true } });
  if (!row || (row.status !== 'APPROVED' && row.status !== 'PAID')) return null;
  const { can: _can, preparedBy: _p, flags: _f, stale: _s, ...view } = await present(user, row.id);
  return view;
}

/** Only whether a settlement exists and how far it has got. No amounts: this is shown on the offboarding case. */
export async function settlementStatus(user: AuthUser, employeeId: string) {
  const row = await db.finalSettlement.findFirst({ where: { employeeId, organizationId: user.organizationId }, select: { id: true, status: true } });
  return { status: row?.status ?? null, id: can(user.systemRole, 'payroll:view') ? (row?.id ?? null) : null };
}

export async function settlementRoutes(app: FastifyInstance) {
  const idParam = z.object({ id: z.string() });
  const view = { preHandler: requirePermission('payroll:view') };
  const prepare = { preHandler: requirePermission('payroll:prepare') };
  const approve = { preHandler: requirePermission('payroll:approve') };

  app.get('/payroll/settlements/mine', (req) => mySettlement(req.user));
  // Status only, for people handling the offboarding case.
  app.get('/payroll/settlements/status/:id', { preHandler: requirePermission('transitions:view_all') }, (req) => settlementStatus(req.user, idParam.parse(req.params).id));
  app.get('/payroll/settlements', view, (req) => listSettlements(req.user));
  app.post('/payroll/settlements', prepare, async (req, reply) => reply.status(201).send(await startSettlement(req.user, z.object({ employeeId: z.string() }).parse(req.body).employeeId)));
  app.get('/payroll/settlements/:id', view, (req) => getSettlement(req.user, idParam.parse(req.params).id));
  app.put('/payroll/settlements/:id', prepare, (req) => recalculateSettlement(req.user, idParam.parse(req.params).id, settlementInputs.parse(req.body)));
  app.post('/payroll/settlements/:id/recalculate', prepare, (req) => recalculateSettlement(req.user, idParam.parse(req.params).id));
  app.post('/payroll/settlements/:id/submit', prepare, (req) => submitSettlement(req.user, idParam.parse(req.params).id));
  app.post('/payroll/settlements/:id/withdraw', prepare, (req) => withdrawSettlement(req.user, idParam.parse(req.params).id));
  app.post('/payroll/settlements/:id/decide', approve, (req) => decideSettlement(req.user, idParam.parse(req.params).id, decision.parse(req.body)));
  app.post('/payroll/settlements/:id/paid', prepare, (req) => markSettlementPaid(req.user, idParam.parse(req.params).id, z.object({ reference: z.string().trim().min(3, 'Enter the bank or batch reference.').max(80) }).parse(req.body).reference));
  app.delete('/payroll/settlements/:id', prepare, async (req, reply) => {
    await discardSettlement(req.user, idParam.parse(req.params).id);
    return reply.status(204).send();
  });
}
