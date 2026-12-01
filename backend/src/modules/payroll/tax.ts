import { randomUUID } from 'node:crypto';
import type { Prisma, TaxDeclaration } from '@prisma/client';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { decryptJson, encryptJson } from '../../shared/crypto.js';
import { db } from '../../shared/db.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { newStorageKey, storage } from '../../shared/storage.js';
import { localDate } from '../../shared/tz.js';
import { RECEIPT_TYPES } from '../expenses/service.js';
import { notify } from '../notifications/service.js';
import { isoDate } from '../time/calc.js';
import { loadPolicy } from '../time/policy.js';
import { NOTHING_DECLARED, monthlyComponents, taxForMonth, type Declared, type PayrollSettings, type Structure, type TaxRegime } from './calc.js';
import { loadSettings, readStructure, structuresAt } from './service.js';
import { financialYear } from './statutory.js';

/**
 * Income-tax declarations.
 *
 * - Each person chooses a regime for the financial year and, under the old regime, declares
 *   what they expect to claim. Until the proof period, declared amounts count. From then on
 *   only what payroll has verified against an uploaded proof counts.
 * - A proof existing never verifies anything: someone in payroll opens it and decides, and
 *   nobody verifies their own.
 * - The employee picks the regime once. After that only payroll changes it, with a reason.
 * - Income from a previous employer always counts. The tax that employer deducted counts
 *   only once payroll has verified it.
 * - Everything here is stored encrypted, and audit entries carry no amounts.
 */

type Tx = Prisma.TransactionClient;
const fieldError = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });
const log = (user: AuthUser, action: string, entityId: string, summary: string, client: Tx | typeof db = db) => audit(user, { action: `payroll.tax_${action}`, entityType: 'TaxDeclaration', entityId, summary }, client);

export const SECTIONS = {
  C80: 'Section 80C investments (insurance, PPF, ELSS, tuition fees)',
  D80: 'Section 80D medical insurance',
  NPS: 'Section 80CCD(1B) pension scheme',
  HOME_LOAN: 'Home loan interest',
  RENT: 'Rent paid for the year',
  OTHER: 'Another deduction',
} as const;
type Section = keyof typeof SECTIONS;
type ItemStatus = 'DECLARED' | 'PROOF_SUBMITTED' | 'VERIFIED' | 'REJECTED';
interface Item {
  id: string; section: Section; label: string; declared: number; status: ItemStatus;
  approved: number | null; note: string | null;
  proofKey: string | null; proofName: string | null; proofMime: string | null;
  decidedById: string | null; decidedAt: string | null;
}
interface Previous { employer: string; income: number; tds: number; verified: boolean }
interface Data { items: Item[]; metro: boolean; previous: Previous | null }
const EMPTY: Data = { items: [], metro: false, previous: null };
const read = (row: Pick<TaxDeclaration, 'dataEncrypted'> | null): Data => (row ? { ...EMPTY, ...decryptJson<Data>(row.dataEncrypted) } : EMPTY);

/** April is position 0, March position 11. */
const position = (month: number) => (month + 8) % 12;
export const inProofPeriod = (month: number, settings: Pick<PayrollSettings, 'proofsFromMonth'>) => position(month) >= position(settings.proofsFromMonth);

/** What counts towards tax today. With `hopeful`, everything not rejected counts, as it would once verified. */
function counted(data: Data, proofPeriod: boolean, hopeful = false): Declared {
  const out = { ...NOTHING_DECLARED, metro: data.metro };
  const key: Record<Section, keyof Omit<Declared, 'metro'>> = { C80: 'c80', D80: 'd80', NPS: 'nps', HOME_LOAN: 'homeLoanInterest', RENT: 'annualRent', OTHER: 'other' };
  for (const i of data.items) {
    const amount = i.status === 'VERIFIED' ? (i.approved ?? 0) : i.status === 'REJECTED' ? 0 : proofPeriod && !hopeful ? 0 : i.declared;
    out[key[i.section]] += amount;
  }
  return out;
}

async function thisYear(organizationId: string) {
  const today = localDate((await loadPolicy(organizationId)).timezone);
  const month = isoDate(today).slice(0, 7);
  return { month, monthNumber: Number(month.slice(5)), ...financialYear(month) };
}

/** What someone declared about an earlier employer in a financial year, for their yearly statement. */
export async function previousEmployer(employeeId: string, fy: string) {
  const row = await db.taxDeclaration.findUnique({ where: { employeeId_financialYear: { employeeId, financialYear: fy } } });
  return read(row).previous;
}

/** What a payroll run needs for each person in a month. */
export async function taxInputs(organizationId: string, month: string, employeeIds: string[], settings: PayrollSettings) {
  const fy = financialYear(month);
  const rows = await db.taxDeclaration.findMany({ where: { organizationId, financialYear: fy.label, employeeId: { in: employeeIds } } });
  const proofPeriod = inProofPeriod(Number(month.slice(5)), settings);
  return new Map(rows.map((r) => {
    const data = read(r);
    return [r.employeeId, {
      regime: r.regime as TaxRegime,
      declared: counted(data, proofPeriod),
      previous: data.previous ? { income: data.previous.income, tds: data.previous.verified ? data.previous.tds : 0 } : { income: 0, tds: 0 },
      // Under the old regime in the proof period, anything not yet verified has stopped counting.
      waiting: r.regime === 'OLD' && proofPeriod && data.items.some((i) => i.status === 'DECLARED' || i.status === 'PROOF_SUBMITTED'),
    }] as const;
  }));
}

/** A full year's tax at a salary under one regime: for comparing the two before choosing. */
function yearEstimate(structure: Structure, settings: PayrollSettings, regime: TaxRegime, declared: Declared) {
  const c = monthlyComponents(structure, settings);
  const pf = settings.pf.enabled && structure.pf ? Math.round((Math.min(c.basic, settings.pf.wageCeiling) * settings.pf.employeeRate) / 100) : 0;
  const r = taxForMonth({ structure, settings, ctx: { regime, monthsAfter: 11, soFar: { taxable: 0, tds: 0, basic: 0, hra: 0, pf: 0, pt: 0 }, assumedMonths: 0, declared }, now: { taxable: structure.monthlyGross, basic: c.basic, hra: c.hra, pf, pt: 0 } });
  return { taxForYear: r.working.taxForYear, taxableIncome: r.working.taxableIncome, reductions: r.working.reductions };
}

// ── Reading ──

async function present(user: AuthUser, employee: { id: string; fullName: string; jobTitle: string }, row: TaxDeclaration | null, own: boolean) {
  const [settings, fy, structures] = await Promise.all([loadSettings(user.organizationId), thisYear(user.organizationId), structuresAt([employee.id], new Date(Date.UTC(9999, 0, 1)))]);
  const data = read(row);
  const regime = (row?.regime ?? settings.defaultRegime) as TaxRegime;
  const proofPeriod = inProofPeriod(fy.monthNumber, settings);
  const structureRow = structures.get(employee.id);
  const structure = structureRow ? readStructure(structureRow) : null;
  const names = await db.user.findMany({ where: { id: { in: data.items.map((i) => i.decidedById).filter((x): x is string => !!x) } }, select: { id: true, name: true } });
  const decide = !own && can(user.systemRole, 'payroll:prepare');
  return {
    employee: { id: employee.id, name: employee.fullName, jobTitle: employee.jobTitle },
    financialYear: fy.label, regime, regimeChosen: !!row?.regimeChosenAt,
    // The employee chooses once; payroll changes it afterwards.
    can: { edit: own, chooseRegime: own && !row?.regimeChosenAt, changeRegime: decide, decide },
    metro: data.metro,
    items: data.items.map((i) => ({
      id: i.id, section: i.section, sectionName: SECTIONS[i.section], label: i.label, declared: i.declared, status: i.status, approved: i.approved, note: i.note,
      hasProof: !!i.proofKey, proofName: i.proofName, decidedBy: names.find((n) => n.id === i.decidedById)?.name ?? null, decidedAt: i.decidedAt,
      // What this line contributes to the calculation today.
      counts: i.status === 'VERIFIED' ? (i.approved ?? 0) : i.status === 'REJECTED' || proofPeriod ? 0 : i.declared,
    })),
    previous: data.previous,
    sections: Object.entries(SECTIONS).map(([code, name]) => ({ code, name })),
    limits: settings.taxLimits, proofPeriod, proofsFromMonth: settings.proofsFromMonth,
    estimate: structure && structure.tds && settings.tds.enabled ? {
      monthlyGross: structure.monthlyGross,
      NEW: yearEstimate(structure, settings, 'NEW', NOTHING_DECLARED),
      // As it would be if everything declared were verified.
      OLD: yearEstimate(structure, settings, 'OLD', counted(data, proofPeriod, true)),
    } : null,
  };
}

/** The signed-in person's own declaration for this financial year. */
export async function myDeclaration(user: AuthUser) {
  if (!user.employeeId) return { linked: false as const };
  const fy = await thisYear(user.organizationId);
  const [employee, row] = await Promise.all([
    db.employee.findUniqueOrThrow({ where: { id: user.employeeId }, select: { id: true, fullName: true, jobTitle: true } }),
    db.taxDeclaration.findUnique({ where: { employeeId_financialYear: { employeeId: user.employeeId, financialYear: fy.label } } }),
  ]);
  return { linked: true as const, ...(await present(user, employee, row, true)) };
}

/** Everyone's declaration status, for payroll. Amounts are not in the list. */
export async function listDeclarations(user: AuthUser) {
  const fy = await thisYear(user.organizationId);
  const settings = await loadSettings(user.organizationId);
  const [employees, rows] = await Promise.all([
    db.employee.findMany({ where: { organizationId: user.organizationId, status: { not: 'DEPARTED' } }, select: { id: true, fullName: true, jobTitle: true, status: true }, orderBy: { fullName: 'asc' } }),
    db.taxDeclaration.findMany({ where: { organizationId: user.organizationId, financialYear: fy.label } }),
  ]);
  await audit(user, { action: 'payroll.tax_list_viewed', entityType: 'TaxDeclaration', entityId: 'list', summary: `${user.name} viewed the tax declarations` });
  return {
    financialYear: fy.label, proofPeriod: inProofPeriod(fy.monthNumber, settings), proofsFromMonth: settings.proofsFromMonth, defaultRegime: settings.defaultRegime, canDecide: can(user.systemRole, 'payroll:prepare'),
    items: employees.map((e) => {
      const row = rows.find((r) => r.employeeId === e.id) ?? null;
      const data = read(row);
      return {
        employee: { id: e.id, name: e.fullName, jobTitle: e.jobTitle, status: e.status },
        regime: (row?.regime ?? settings.defaultRegime) as TaxRegime, chosen: !!row?.regimeChosenAt, isSelf: e.id === user.employeeId,
        lines: data.items.length,
        toVerify: data.items.filter((i) => i.status === 'PROOF_SUBMITTED').length + (data.previous && !data.previous.verified ? 1 : 0),
        withoutProof: data.items.filter((i) => i.status === 'DECLARED').length,
      };
    }),
  };
}

async function employeeOf(user: AuthUser, employeeId: string) {
  const e = await db.employee.findFirst({ where: { id: employeeId, organizationId: user.organizationId }, select: { id: true, fullName: true, jobTitle: true } });
  if (!e) throw notFound('Employee');
  return e;
}

/** One person's declaration, for payroll. The view is recorded. */
export async function getDeclaration(user: AuthUser, employeeId: string) {
  const employee = await employeeOf(user, employeeId);
  const fy = await thisYear(user.organizationId);
  const row = await db.taxDeclaration.findUnique({ where: { employeeId_financialYear: { employeeId, financialYear: fy.label } } });
  await log(user, 'viewed', row?.id ?? employeeId, `${user.name} viewed ${employee.fullName}'s tax declaration`);
  return present(user, employee, row, employeeId === user.employeeId);
}

// ── Changing ──

/** Loads, changes and saves one declaration under a lock, so an employee and payroll cannot overwrite each other. */
async function change<T>(user: AuthUser, employeeId: string, fn: (data: Data, row: TaxDeclaration | null, tx: Tx) => Promise<{ data: Data; row?: Partial<Pick<TaxDeclaration, 'regime' | 'regimeChosenAt'>>; result: T }>): Promise<T> {
  const [fy, settings] = await Promise.all([thisYear(user.organizationId), loadSettings(user.organizationId)]);
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`tax:${employeeId}`}))`;
    const row = await tx.taxDeclaration.findUnique({ where: { employeeId_financialYear: { employeeId, financialYear: fy.label } } });
    const out = await fn(read(row), row, tx);
    const saved = { dataEncrypted: encryptJson(out.data), ...out.row };
    if (row) await tx.taxDeclaration.update({ where: { id: row.id }, data: saved });
    else await tx.taxDeclaration.create({ data: { organizationId: user.organizationId, employeeId, financialYear: fy.label, regime: settings.defaultRegime, ...saved } });
    return out.result;
  });
}

const money = z.number().min(1, 'Enter an amount.').max(100_000_000).multipleOf(0.01);
export const declarationInput = z.object({
  regime: z.enum(['NEW', 'OLD']),
  metro: z.boolean().default(false),
  items: z.array(z.object({ id: z.string().optional(), section: z.enum(Object.keys(SECTIONS) as [Section, ...Section[]]), label: z.string().trim().min(2, 'Say what this is.').max(80), declared: money })).max(20),
  previous: z.object({ employer: z.string().trim().min(2, 'Name the employer.').max(80), income: z.number().min(0).max(1_000_000_000), tds: z.number().min(0).max(1_000_000_000) }).refine((p) => p.tds <= p.income, { path: ['tds'], message: 'Tax deducted cannot be more than the income.' }).nullable().default(null),
});

/** The employee saves their own declaration. Changing a decided line sends it back for verification. */
export async function saveMine(user: AuthUser, input: z.infer<typeof declarationInput>) {
  if (!user.employeeId) throw forbidden('Your login is not linked to an employee record.');
  const employeeId = user.employeeId;
  const removed: string[] = [];
  await change(user, employeeId, async (data, row, tx) => {
    if (row?.regimeChosenAt && row.regime !== input.regime) throw fieldError('regime', 'You have already chosen your regime for this year. Ask payroll to change it.');
    const items = input.items.map((i): Item => {
      const old = i.id ? data.items.find((x) => x.id === i.id) : undefined;
      if (i.id && !old) throw badRequest('One of these lines no longer exists. Reload and try again.');
      if (!old) return { id: randomUUID(), section: i.section, label: i.label, declared: i.declared, status: 'DECLARED', approved: null, note: null, proofKey: null, proofName: null, proofMime: null, decidedById: null, decidedAt: null };
      const same = old.section === i.section && old.declared === i.declared && old.label === i.label;
      // A change after a decision means the decision no longer describes this line.
      return same ? old : { ...old, section: i.section, label: i.label, declared: i.declared, status: old.proofKey ? 'PROOF_SUBMITTED' : 'DECLARED', approved: null, note: null, decidedById: null, decidedAt: null };
    });
    for (const gone of data.items.filter((x) => !items.some((i) => i.id === x.id))) if (gone.proofKey) removed.push(gone.proofKey);
    const before = data.previous;
    const previous = input.previous ? { ...input.previous, verified: !!before?.verified && before.income === input.previous.income && before.tds === input.previous.tds && before.employer === input.previous.employer } : null;
    await log(user, 'saved', row?.id ?? employeeId, `${user.name} updated their tax declaration`, tx);
    return { data: { items, metro: input.metro, previous }, row: { regime: input.regime, regimeChosenAt: row?.regimeChosenAt ?? new Date() }, result: null };
  });
  await Promise.all(removed.map((k) => storage.remove(k).catch(() => {})));
  return myDeclaration(user);
}

/** Attaches the proof for one line. Replaces an earlier one, and asks payroll to look. */
export async function attachProof(user: AuthUser, itemId: string, file: { filename: string; mimetype: string; buffer: Buffer }) {
  if (!user.employeeId) throw forbidden('Your login is not linked to an employee record.');
  const name = file.filename.replace(/[^\w.\- ]+/g, '_').slice(-100) || 'proof';
  const rule = RECEIPT_TYPES[file.mimetype];
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  if (!rule || !rule.ext.includes(ext)) throw badRequest('Upload the proof as a PDF or a photo (PNG or JPG).');
  if (file.buffer.length === 0) throw badRequest('This file is empty.');
  if (!rule.magic.every((b, i) => file.buffer[i] === b)) throw badRequest('This file does not match its type. Export it again and retry.');
  const key = newStorageKey(user.organizationId);
  await storage.put(key, file.buffer);
  let replaced: string | null = null;
  try {
    await change(user, user.employeeId, async (data, row, tx) => {
      const item = data.items.find((i) => i.id === itemId);
      if (!item) throw notFound('Declaration line');
      replaced = item.proofKey;
      Object.assign(item, { proofKey: key, proofName: name, proofMime: file.mimetype, status: 'PROOF_SUBMITTED', approved: null, note: null, decidedById: null, decidedAt: null } satisfies Partial<Item>);
      await log(user, 'proof_added', row?.id ?? user.employeeId!, `${user.name} attached a proof to their tax declaration`, tx);
      return { data, result: null };
    });
  } catch (err) {
    await storage.remove(key).catch(() => {});
    throw err;
  }
  if (replaced) await storage.remove(replaced).catch(() => {});
  const reviewers = await db.user.findMany({ where: { organizationId: user.organizationId, isActive: true, systemRole: 'PAYROLL', id: { not: user.id } }, select: { id: true } });
  await notify(user.organizationId, reviewers.map((r) => ({ userId: r.id, type: 'TAX_DECLARATION' as const, title: `${user.name} added a tax proof to verify`, link: `/payroll?tab=tax&employee=${user.employeeId}`, dedupeKey: `taxproof:${user.employeeId}:${isoDate(new Date())}:${r.id}` })));
  return myDeclaration(user);
}

/** A proof file: for its owner, and for anyone who may see payroll. */
export async function readProof(user: AuthUser, employeeId: string, itemId: string) {
  const own = employeeId === user.employeeId;
  if (!own && !can(user.systemRole, 'payroll:view')) throw notFound('Proof');
  const employee = await employeeOf(user, employeeId);
  const fy = await thisYear(user.organizationId);
  const row = await db.taxDeclaration.findUnique({ where: { employeeId_financialYear: { employeeId, financialYear: fy.label } } });
  const item = read(row).items.find((i) => i.id === itemId);
  if (!item?.proofKey) throw notFound('Proof');
  if (!own) await log(user, 'proof_viewed', row!.id, `${user.name} opened a tax proof from ${employee.fullName}`);
  return { data: await storage.read(item.proofKey), mime: item.proofMime ?? 'application/octet-stream' };
}

const notOwn = (user: AuthUser, employeeId: string) => {
  if (user.employeeId === employeeId) throw forbidden('You cannot decide your own tax declaration. Someone else in payroll must do it.');
};
const tell = (user: AuthUser, employeeId: string, title: string, body?: string) =>
  db.user.findFirst({ where: { employeeId, isActive: true }, select: { id: true } }).then((u) => (u ? notify(user.organizationId, [{ userId: u.id, type: 'TAX_DECLARATION', title, body, link: '/pay/tax' }]) : undefined));

export const itemDecision = z.object({ decision: z.enum(['VERIFY', 'REJECT']), approved: z.number().min(0).max(100_000_000).multipleOf(0.01).optional(), note: z.string().trim().max(300).optional() });

/** Payroll checks one line against its proof. Nothing is verified without a proof to check it against. */
export async function decideItem(user: AuthUser, employeeId: string, itemId: string, input: z.infer<typeof itemDecision>) {
  notOwn(user, employeeId);
  const employee = await employeeOf(user, employeeId);
  if (input.decision === 'REJECT' && (input.note?.length ?? 0) < 5) throw fieldError('note', 'Say why, so they can correct it.');
  let label = '';
  await change(user, employeeId, async (data, row, tx) => {
    const item = data.items.find((i) => i.id === itemId);
    if (!item || !row) throw notFound('Declaration line');
    label = item.label;
    if (input.decision === 'VERIFY') {
      if (!item.proofKey) throw conflict('There is no proof attached to this line, so there is nothing to verify it against.');
      const approved = input.approved ?? item.declared;
      if (approved <= 0) throw fieldError('approved', 'Enter the amount the proof supports, or reject the line.');
      if (approved > item.declared) throw fieldError('approved', 'This is more than they declared.');
      if (approved < item.declared && (input.note?.length ?? 0) < 5) throw fieldError('note', 'Say why less than the declared amount is accepted.');
      Object.assign(item, { status: 'VERIFIED', approved, note: input.note || null, decidedById: user.id, decidedAt: new Date().toISOString() } satisfies Partial<Item>);
    } else {
      Object.assign(item, { status: 'REJECTED', approved: null, note: input.note!, decidedById: user.id, decidedAt: new Date().toISOString() } satisfies Partial<Item>);
    }
    await log(user, input.decision === 'VERIFY' ? 'line_verified' : 'line_rejected', row.id, `${input.decision === 'VERIFY' ? 'Verified' : 'Rejected'} a line of ${employee.fullName}'s tax declaration`, tx);
    return { data, result: null };
  });
  await tell(user, employeeId, input.decision === 'VERIFY' ? `Your tax proof was verified: ${label}` : `Your tax proof was not accepted: ${label}`, input.note ? `${user.name}: ${input.note}` : undefined);
  return getDeclaration(user, employeeId);
}

/** Payroll confirms the previous employer's figures (from Form 12B or a final payslip), so the tax they deducted counts. */
export async function verifyPrevious(user: AuthUser, employeeId: string) {
  notOwn(user, employeeId);
  const employee = await employeeOf(user, employeeId);
  await change(user, employeeId, async (data, row, tx) => {
    if (!data.previous || !row) throw notFound('Previous employment');
    if (data.previous.verified) throw conflict('These figures are already verified.');
    data.previous.verified = true;
    await log(user, 'previous_verified', row.id, `Verified ${employee.fullName}'s income from a previous employer`, tx);
    return { data, result: null };
  });
  await tell(user, employeeId, 'Your previous employer\'s income and tax were verified');
  return getDeclaration(user, employeeId);
}

export const regimeInput = z.object({ regime: z.enum(['NEW', 'OLD']), reason: z.string().trim().min(5, 'Say why, for the record.').max(200) });

/** Payroll sets someone's regime, for example at their written request after they have already chosen. */
export async function setRegime(user: AuthUser, employeeId: string, input: z.infer<typeof regimeInput>) {
  notOwn(user, employeeId);
  const employee = await employeeOf(user, employeeId);
  await change(user, employeeId, async (data, row, tx) => {
    if (row?.regime === input.regime && row.regimeChosenAt) throw conflict('They are already on this regime.');
    await audit(user, { action: 'payroll.tax_regime_set', entityType: 'TaxDeclaration', entityId: row?.id ?? employeeId, summary: `Set ${employee.fullName}'s tax regime to ${input.regime === 'NEW' ? 'new' : 'old'}`, metadata: { reason: input.reason } }, tx);
    return { data, row: { regime: input.regime, regimeChosenAt: row?.regimeChosenAt ?? new Date() }, result: null };
  });
  await tell(user, employeeId, `Your tax regime was set to the ${input.regime === 'NEW' ? 'new' : 'old'} regime`, `${user.name}: ${input.reason}`);
  return getDeclaration(user, employeeId);
}
