import type { Prisma } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import type { AuthUser } from '../../shared/auth.js';
import { requirePermission } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { encryptJson } from '../../shared/crypto.js';
import { addDays } from '../../shared/dates.js';
import { db } from '../../shared/db.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { newStorageKey, storage } from '../../shared/storage.js';
import { localDate } from '../../shared/tz.js';
import { notify } from '../notifications/service.js';
import { isoDate, parseDate } from '../time/calc.js';
import { approvableEmployeeIds, assertCanDecide, loadPolicy, notifyApprovers } from '../time/policy.js';

/**
 * Expense claims.
 *
 * An employee records what they paid, attaches the receipt and submits it.
 * Their manager (or finance) approves it, never the claimant. An approved
 * claim is not paid from here: it becomes a one-off earning in the next open
 * payroll month, so it goes through payroll's own two-person approval and
 * shows on the payslip.
 */

const fieldError = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });
const POLICY_KEY = 'expenses.policy';
const WORKING: ('ACTIVE' | 'ON_NOTICE')[] = ['ACTIVE', 'ON_NOTICE'];

export const policyInput = z.object({
  /** A receipt must be attached to claims above this amount. */
  receiptRequiredAbove: z.number().min(0).max(1_000_000),
  categories: z.array(z.object({ name: z.string().trim().min(2).max(40), limit: z.number().min(1).max(10_000_000).nullable() })).min(1).max(20)
    .refine((c) => new Set(c.map((x) => x.name.toLowerCase())).size === c.length, 'Each category needs a different name.'),
});
type ExpensePolicy = z.infer<typeof policyInput>;
const DEFAULT_POLICY: ExpensePolicy = {
  receiptRequiredAbove: 500,
  categories: [{ name: 'Travel', limit: 25_000 }, { name: 'Accommodation', limit: 15_000 }, { name: 'Meals', limit: 3_000 }, { name: 'Equipment', limit: 20_000 }, { name: 'Training', limit: 30_000 }, { name: 'Other', limit: 5_000 }],
};
export async function loadExpensePolicy(organizationId: string): Promise<ExpensePolicy> {
  const row = await db.organizationSetting.findUnique({ where: { organizationId_key: { organizationId, key: POLICY_KEY } } });
  const parsed = policyInput.safeParse(row?.value);
  return parsed.success ? parsed.data : DEFAULT_POLICY;
}

const claimInput = z.object({
  title: z.string().trim().min(3, 'Say what this was for.').max(100),
  category: z.string().trim().min(1, 'Choose a category.'),
  expenseDate: z.iso.date('Enter the date on the receipt.'),
  amount: z.number().min(1, 'Enter the amount.').max(1_000_000, 'Claims above ₹10,00,000 go through finance directly.').multipleOf(0.01),
  description: z.string().trim().max(500).nullish().transform((v) => v || null),
  justification: z.string().trim().max(500).nullish().transform((v) => v || null),
  projectId: z.string().nullish().transform((v) => v || null),
});

const include = { employee: { select: { id: true, fullName: true, jobTitle: true, department: { select: { name: true } } } }, project: { select: { id: true, name: true, code: true } } } as const;
type Row = Prisma.ExpenseClaimGetPayload<{ include: typeof include }>;

async function present(rows: Row[], user: AuthUser, canDecide: boolean) {
  const [adjustments, deciders] = await Promise.all([
    db.payAdjustment.findMany({ where: { id: { in: rows.map((r) => r.payAdjustmentId).filter((x): x is string => !!x) } }, select: { id: true, status: true } }),
    db.user.findMany({ where: { id: { in: rows.map((r) => r.decidedById).filter((x): x is string => !!x) } }, select: { id: true, name: true } }),
  ]);
  return rows.map((r) => {
    const own = r.employeeId === user.employeeId;
    const pay = adjustments.find((a) => a.id === r.payAdjustmentId)?.status ?? null;
    return {
      id: r.id, title: r.title, category: r.category, expenseDate: r.expenseDate, amount: Number(r.amount), description: r.description, justification: r.justification, status: r.status, flags: r.flags,
      hasReceipt: !!r.receiptKey, receiptName: r.receiptName, submittedAt: r.submittedAt, decidedBy: deciders.find((d) => d.id === r.decidedById)?.name ?? null, decidedAt: r.decidedAt, decisionNote: r.decisionNote, isDemo: r.isDemo,
      project: r.project, employee: { id: r.employee.id, name: r.employee.fullName, jobTitle: r.employee.jobTitle, department: r.employee.department?.name ?? null },
      // How repayment stands: waiting for that month's payroll, paid with it, or taken out of it by payroll.
      payment: r.status === 'APPROVED' ? { month: r.payMonth, state: pay === 'APPLIED' ? 'PAID' : pay === 'CANCELLED' ? 'CANCELLED' : 'SCHEDULED' } : null,
      can: {
        edit: own && (r.status === 'DRAFT' || r.status === 'REJECTED'),
        submit: own && (r.status === 'DRAFT' || r.status === 'REJECTED'),
        withdraw: own && r.status === 'SUBMITTED',
        remove: own && r.status === 'DRAFT',
        decide: !own && canDecide && r.status === 'SUBMITTED',
      },
    };
  });
}

async function claimant(user: AuthUser) {
  if (!user.employeeId) throw forbidden('Your login is not linked to an employee record, so it cannot claim expenses.');
  const e = await db.employee.findUniqueOrThrow({ where: { id: user.employeeId }, select: { id: true, fullName: true, status: true, joiningDate: true, lastWorkingDay: true } });
  if (!WORKING.includes(e.status as 'ACTIVE')) throw forbidden('Expenses can be claimed once you have joined.');
  return e;
}

async function checked(user: AuthUser, input: z.infer<typeof claimInput>) {
  const employee = await claimant(user);
  const [policy, time] = await Promise.all([loadExpensePolicy(user.organizationId), loadPolicy(user.organizationId)]);
  const today = localDate(time.timezone);
  const category = policy.categories.find((c) => c.name === input.category);
  if (!category) throw fieldError('category', 'Choose a category.');
  const expenseDate = parseDate(input.expenseDate);
  if (expenseDate > today) throw fieldError('expenseDate', 'This date is in the future.');
  if (expenseDate < addDays(today, -90)) throw fieldError('expenseDate', 'Expenses can be claimed for 90 days. Ask finance about anything older.');
  if (expenseDate < employee.joiningDate) throw fieldError('expenseDate', 'This is before your joining date.');
  if (input.projectId && !(await db.project.findFirst({ where: { id: input.projectId, organizationId: user.organizationId, status: 'ACTIVE' }, select: { id: true } }))) throw fieldError('projectId', 'Choose an active project.');
  return { employee, policy, data: { title: input.title, category: input.category, expenseDate, amount: input.amount, description: input.description, justification: input.justification, projectId: input.projectId } };
}

const ownClaim = async (user: AuthUser, id: string) => {
  const row = await db.expenseClaim.findFirst({ where: { id, organizationId: user.organizationId, employeeId: user.employeeId ?? '-' } });
  if (!row) throw notFound('Expense claim');
  return row;
};
const one = async (user: AuthUser, id: string) => (await present([await db.expenseClaim.findUniqueOrThrow({ where: { id }, include })], user, false))[0]!;

export async function myExpenses(user: AuthUser) {
  const approvable = await approvableEmployeeIds(user, 'expenses:manage');
  const policy = await loadExpensePolicy(user.organizationId);
  const base = { policy, canApprove: approvable === 'ALL' || approvable.length > 0, canManage: can(user.systemRole, 'expenses:manage') };
  if (!user.employeeId) return { ...base, linked: false as const, items: [], projects: [] };
  const [rows, projects] = await Promise.all([
    db.expenseClaim.findMany({ where: { employeeId: user.employeeId }, include, orderBy: { createdAt: 'desc' }, take: 100 }),
    db.project.findMany({ where: { organizationId: user.organizationId, status: 'ACTIVE', OR: [{ openToAll: true }, { allocations: { some: { employeeId: user.employeeId } } }] }, select: { id: true, name: true, code: true }, orderBy: { name: 'asc' } }),
  ]);
  return { ...base, linked: true as const, items: await present(rows, user, false), projects };
}

export async function saveClaim(user: AuthUser, id: string | null, raw: unknown) {
  const { employee, data } = await checked(user, claimInput.parse(raw));
  if (id) {
    const row = await ownClaim(user, id);
    if (row.status !== 'DRAFT' && row.status !== 'REJECTED') throw conflict('This claim has been submitted. Withdraw it to make changes.');
    await db.expenseClaim.update({ where: { id }, data });
    return one(user, id);
  }
  const row = await db.expenseClaim.create({ data: { ...data, organizationId: user.organizationId, employeeId: employee.id } });
  return one(user, row.id);
}

export async function removeClaim(user: AuthUser, id: string) {
  const row = await ownClaim(user, id);
  if (row.status !== 'DRAFT') throw conflict('Only a draft can be deleted.');
  await db.expenseClaim.delete({ where: { id } });
  if (row.receiptKey) await storage.remove(row.receiptKey).catch(() => {});
}

export const RECEIPT_TYPES: Record<string, { ext: string[]; magic: number[] }> = {
  'application/pdf': { ext: ['pdf'], magic: [0x25, 0x50, 0x44, 0x46] },
  'image/png': { ext: ['png'], magic: [0x89, 0x50, 0x4e, 0x47] },
  'image/jpeg': { ext: ['jpg', 'jpeg'], magic: [0xff, 0xd8, 0xff] },
};

export async function attachReceipt(user: AuthUser, id: string, file: { filename: string; mimetype: string; buffer: Buffer }) {
  const row = await ownClaim(user, id);
  if (row.status !== 'DRAFT' && row.status !== 'REJECTED') throw conflict('This claim has been submitted. Withdraw it to change the receipt.');
  const name = file.filename.replace(/[^\w.\- ]+/g, '_').slice(-100) || 'receipt';
  const rule = RECEIPT_TYPES[file.mimetype];
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  if (!rule || !rule.ext.includes(ext)) throw badRequest('Upload the receipt as a PDF or a photo (PNG or JPG).');
  if (file.buffer.length === 0) throw badRequest('This file is empty.');
  if (!rule.magic.every((b, i) => file.buffer[i] === b)) throw badRequest('This file does not match its type. Export it again and retry.');
  const key = newStorageKey(user.organizationId);
  await storage.put(key, file.buffer);
  await db.expenseClaim.update({ where: { id }, data: { receiptKey: key, receiptName: name, receiptMime: file.mimetype } });
  if (row.receiptKey) await storage.remove(row.receiptKey).catch(() => {});
  return one(user, id);
}

/** The receipt, for the claimant and for whoever may decide the claim. */
export async function readReceipt(user: AuthUser, id: string) {
  const row = await db.expenseClaim.findFirst({ where: { id, organizationId: user.organizationId } });
  if (!row) throw notFound('Expense claim');
  if (row.employeeId !== user.employeeId) await assertCanDecide(user, row.employeeId, 'expenses:manage', 'Expense claim');
  if (!row.receiptKey) throw notFound('Receipt');
  return { data: await storage.read(row.receiptKey), mime: row.receiptMime ?? 'application/octet-stream' };
}

export async function submitClaim(user: AuthUser, id: string) {
  const row = await ownClaim(user, id);
  const employee = await claimant(user);
  if (row.status !== 'DRAFT' && row.status !== 'REJECTED') throw conflict(`This claim is already ${row.status.toLowerCase()}.`);
  const policy = await loadExpensePolicy(user.organizationId);
  const amount = Number(row.amount);
  if (amount > policy.receiptRequiredAbove && !row.receiptKey) throw conflict(`Attach the receipt. One is needed for anything above ₹${policy.receiptRequiredAbove}.`);
  const limit = policy.categories.find((c) => c.name === row.category)?.limit ?? null;
  const flags: string[] = [];
  if (limit !== null && amount > limit) {
    if ((row.justification?.length ?? 0) < 10) throw fieldError('justification', `This is over the ₹${limit} limit for ${row.category.toLowerCase()}. Say why, for your approver.`);
    flags.push('OVER_LIMIT');
  }
  // The same amount on the same day twice is usually a mistake. The approver is told; it is not blocked.
  if (await db.expenseClaim.findFirst({ where: { employeeId: row.employeeId, id: { not: id }, expenseDate: row.expenseDate, amount: row.amount, status: { in: ['SUBMITTED', 'APPROVED'] } }, select: { id: true } })) flags.push('POSSIBLE_DUPLICATE');
  const done = await db.expenseClaim.updateMany({ where: { id, status: { in: ['DRAFT', 'REJECTED'] } }, data: { status: 'SUBMITTED', submittedAt: new Date(), flags, decidedById: null, decidedAt: null, decisionNote: null } });
  if (!done.count) throw conflict('This claim was changed elsewhere. Reload and try again.');
  await audit(user, { action: 'expense.submitted', entityType: 'ExpenseClaim', entityId: id, employeeId: row.employeeId, summary: `${employee.fullName} submitted an expense claim (${row.category.toLowerCase()})` });
  await notifyApprovers(user.organizationId, row.employeeId, { type: 'EXPENSE_SUBMITTED', title: `${employee.fullName} submitted an expense claim`, body: `${row.title}, ${row.category.toLowerCase()}.`, link: '/expenses?tab=approvals' }, ['PAYROLL', 'ADMIN']);
  return one(user, id);
}

export async function withdrawClaim(user: AuthUser, id: string) {
  await ownClaim(user, id);
  const done = await db.expenseClaim.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: 'DRAFT', submittedAt: null } });
  if (!done.count) throw conflict('Only a claim that is waiting for a decision can be withdrawn.');
  return one(user, id);
}

const listQuery = z.object({ status: z.enum(['SUBMITTED', 'APPROVED', 'REJECTED']).default('SUBMITTED'), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) });

export async function listApprovals(user: AuthUser, q: z.infer<typeof listQuery>) {
  const ids = await approvableEmployeeIds(user, 'expenses:manage');
  const where: Prisma.ExpenseClaimWhereInput = { organizationId: user.organizationId, status: q.status, ...(ids === 'ALL' ? {} : { employeeId: { in: ids } }), ...(user.employeeId ? { NOT: { employeeId: user.employeeId } } : {}) };
  const [total, rows, sum] = await Promise.all([
    db.expenseClaim.count({ where }),
    db.expenseClaim.findMany({ where, include, orderBy: q.status === 'SUBMITTED' ? { submittedAt: 'asc' } : { decidedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    db.expenseClaim.aggregate({ where, _sum: { amount: true } }),
  ]);
  return { total, totalAmount: Number(sum._sum.amount ?? 0), page: q.page, pageSize: q.pageSize, items: await present(rows, user, true) };
}

const decisionInput = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(500).optional() });

/** The first month payroll has not yet locked: approved claims are repaid with that month's pay. */
async function openPayMonth(organizationId: string): Promise<string> {
  const today = localDate((await loadPolicy(organizationId)).timezone);
  let month = isoDate(today).slice(0, 7);
  for (let i = 0; i < 12; i++) {
    const run = await db.payrollRun.findUnique({ where: { organizationId_month: { organizationId, month } }, select: { status: true } });
    if (!run || run.status === 'DRAFT') return month;
    const [y, m] = month.split('-').map(Number) as [number, number];
    month = isoDate(new Date(Date.UTC(y, m, 1))).slice(0, 7);
  }
  return month;
}

export async function decideClaim(user: AuthUser, id: string, input: z.infer<typeof decisionInput>) {
  const row = await db.expenseClaim.findFirst({ where: { id, organizationId: user.organizationId }, include });
  if (!row) throw notFound('Expense claim');
  await assertCanDecide(user, row.employeeId, 'expenses:manage', 'Expense claim');
  if (input.decision === 'REJECT' && (input.note?.length ?? 0) < 5) throw fieldError('note', 'Say why, so they know what to change.');
  if (row.flags.includes('OVER_LIMIT') && input.decision === 'APPROVE' && (input.note?.length ?? 0) < 5) throw fieldError('note', 'This is over the policy limit. Say why you are approving it.');
  const month = input.decision === 'APPROVE' ? await openPayMonth(user.organizationId) : null;

  await db.$transaction(async (tx) => {
    const done = await tx.expenseClaim.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', decidedById: user.id, decidedAt: new Date(), decisionNote: input.note || null } });
    if (!done.count) throw conflict(`This claim is ${row.status === 'DRAFT' ? 'no longer submitted' : `already ${row.status.toLowerCase()}`}.`);
    if (month) {
      // Repaid through payroll: a one-off earning, visible in that month's run and on the payslip.
      const adjustment = await tx.payAdjustment.create({ data: { organizationId: user.organizationId, employeeId: row.employeeId, month, isEarning: true, label: `Expense: ${row.title}`.slice(0, 60), // A repaid expense is not income, so it is left out of the tax calculation.
        dataEncrypted: encryptJson({ amount: Number(row.amount), taxable: false, note: `Approved expense claim (${row.category.toLowerCase()})` }), createdById: user.id } });
      await tx.expenseClaim.update({ where: { id }, data: { payAdjustmentId: adjustment.id, payMonth: month } });
    }
    await audit(user, { action: input.decision === 'APPROVE' ? 'expense.approved' : 'expense.rejected', entityType: 'ExpenseClaim', entityId: id, employeeId: row.employeeId, summary: `${input.decision === 'APPROVE' ? 'Approved' : 'Rejected'} ${row.employee.fullName}'s expense claim (${row.category.toLowerCase()})` }, tx);
    const recipient = await tx.user.findFirst({ where: { employeeId: row.employeeId, isActive: true }, select: { id: true } });
    await notify(user.organizationId, [recipient ? { userId: recipient.id, type: 'EXPENSE_DECIDED', title: `Expense claim ${input.decision === 'APPROVE' ? 'approved' : 'not approved'}`, body: `${row.title}.${month ? ` It will be repaid with ${month} payroll.` : ''}${input.note ? ` ${user.name}: ${input.note}` : ''}`, link: '/expenses' } : null], tx);
  });
  return (await present([await db.expenseClaim.findUniqueOrThrow({ where: { id }, include })], user, true))[0]!;
}

export async function expenseRoutes(app: FastifyInstance) {
  const idParam = z.object({ id: z.string() });
  app.get('/expenses/mine', (req) => myExpenses(req.user));
  app.post('/expenses', async (req, reply) => reply.status(201).send(await saveClaim(req.user, null, req.body)));
  app.put('/expenses/:id', (req) => saveClaim(req.user, idParam.parse(req.params).id, req.body));
  app.delete('/expenses/:id', async (req, reply) => {
    await removeClaim(req.user, idParam.parse(req.params).id);
    return reply.status(204).send();
  });
  app.post('/expenses/:id/receipt', async (req) => {
    const file = await req.file();
    if (!file) throw badRequest('Choose a file to upload.');
    const buffer = await file.toBuffer().catch(() => {
      throw new AppError(413, 'FILE_TOO_LARGE', `Files can be up to ${config.MAX_UPLOAD_MB} MB.`);
    });
    return attachReceipt(req.user, idParam.parse(req.params).id, { filename: file.filename, mimetype: file.mimetype, buffer });
  });
  app.get('/expenses/:id/receipt', async (req, reply) => {
    const { data, mime } = await readReceipt(req.user, idParam.parse(req.params).id);
    return reply.header('Content-Type', mime).header('Content-Disposition', 'inline').header('Cache-Control', 'private, no-store')
      // If someone opened this URL directly, nothing in it may run or load anything.
      .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox").send(data);
  });
  app.post('/expenses/:id/submit', (req) => submitClaim(req.user, idParam.parse(req.params).id));
  app.post('/expenses/:id/withdraw', (req) => withdrawClaim(req.user, idParam.parse(req.params).id));
  app.get('/expenses/approvals', (req) => listApprovals(req.user, listQuery.parse(req.query)));
  app.post('/expenses/:id/decide', (req) => decideClaim(req.user, idParam.parse(req.params).id, decisionInput.parse(req.body)));
  app.get('/expenses/policy', (req) => loadExpensePolicy(req.user.organizationId));
  app.put('/expenses/policy', { preHandler: requirePermission('expenses:manage') }, async (req) => {
    const value = policyInput.parse(req.body);
    await db.organizationSetting.upsert({ where: { organizationId_key: { organizationId: req.user.organizationId, key: POLICY_KEY } }, update: { value }, create: { organizationId: req.user.organizationId, key: POLICY_KEY, value } });
    await audit(req.user, { action: 'expense.policy_updated', entityType: 'OrganizationSetting', entityId: POLICY_KEY, summary: 'Changed the expense policy' });
    return loadExpensePolicy(req.user.organizationId);
  });
}
