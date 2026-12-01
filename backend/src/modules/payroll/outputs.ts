import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { decryptJson, encryptJson } from '../../shared/crypto.js';
import { db } from '../../shared/db.js';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { newStorageKey, storage } from '../../shared/storage.js';
import { localDate } from '../../shared/tz.js';
import { notify } from '../notifications/service.js';
import { isoDate } from '../time/calc.js';
import { loadPolicy } from '../time/policy.js';
import { STATES, round2, type PayrollSettings, type PayslipData } from './calc.js';
import { csv, payslipPdf, statementPdf, type Cell } from './pdf.js';
import { fieldError, getPayslip, loadSettings, log, monthLabel, readStructure, structuresAt } from './service.js';
import { financialYear } from './statutory.js';
import { previousEmployer } from './tax.js';

/**
 * What leaves payroll once a run is approved: the bank transfer file, the
 * provident fund and ESI returns, the tax lists, payslip PDFs and the yearly
 * tax statement.
 *
 * - Files exist only for an approved (or paid) run, so they always match what
 *   was approved. NEXORA produces them; a person uploads them to the bank or
 *   the portal, and nothing here claims that happened.
 * - Nothing is invented. Someone with no verified bank account, or no UAN or
 *   ESI number on record, is left out of that file and named with the reason.
 * - The files hold account numbers and tax numbers, so only people who prepare
 *   or approve payroll can produce them, and every download is recorded
 *   (without amounts).
 * - Form 16 comes from the tax department's portal. NEXORA does not generate
 *   it: payroll uploads the issued certificate and the employee downloads it.
 */

// ── The organisation's own registrations ──

const EMPLOYER_KEY = 'payroll.employer';
const optional = (pattern: RegExp, message: string, max = 40) => z.string().trim().toUpperCase().max(max).refine((v) => v === '' || pattern.test(v), message).default('');
export const employerInput = z.object({
  /** The registered name, when it differs from the name used in NEXORA. */
  legalName: z.string().trim().max(120).default(''),
  address: z.string().trim().max(300).default(''),
  pan: optional(/^[A-Z]{5}\d{4}[A-Z]$/, 'Enter the PAN as on the card, e.g. ABCDE1234F.'),
  tan: optional(/^[A-Z]{4}\d{5}[A-Z]$/, 'Enter the 10-character TAN, e.g. BLRH01234A.'),
  pfCode: optional(/^[A-Z]{5}\d{10,17}$/, 'Enter the establishment code as on the EPFO portal, e.g. KABLR0012345000.'),
  esiCode: optional(/^\d{17}$/, 'Enter the 17-digit ESI employer code.'),
  signatoryName: z.string().trim().max(80).default(''),
  signatoryTitle: z.string().trim().max(80).default(''),
  /** The pension share of the employer's provident fund contribution, used to split it on the return. */
  eps: z.object({ rate: z.number().min(0).max(100), wageCeiling: z.number().min(0).max(1_000_000) }).default({ rate: 8.33, wageCeiling: 15_000 }),
});
export type Employer = z.infer<typeof employerInput>;

export async function loadEmployer(organizationId: string): Promise<Employer> {
  const row = await db.organizationSetting.findUnique({ where: { organizationId_key: { organizationId, key: EMPLOYER_KEY } } });
  const parsed = employerInput.safeParse(row?.value ?? {});
  return parsed.success ? parsed.data : employerInput.parse({});
}
export async function getEmployer(user: AuthUser) {
  return { ...(await loadEmployer(user.organizationId)), canEdit: can(user.systemRole, 'payroll:approve') };
}
export async function saveEmployer(user: AuthUser, input: Employer) {
  await db.organizationSetting.upsert({ where: { organizationId_key: { organizationId: user.organizationId, key: EMPLOYER_KEY } }, update: { value: input }, create: { organizationId: user.organizationId, key: EMPLOYER_KEY, value: input } });
  await log(user, 'employer_updated', 'OrganizationSetting', EMPLOYER_KEY, 'Changed the organisation\'s payroll registrations');
  return getEmployer(user);
}

// ── Each person's provident fund and ESI numbers ──

interface Ids { uan: string; esiNumber: string }
const digitsOnly = (v: unknown) => (typeof v === 'string' ? v.replace(/[\s-]/g, '') : v);
export const idsInput = z.object({
  uan: z.preprocess(digitsOnly, z.string().refine((v) => v === '' || /^\d{12}$/.test(v), 'Enter the 12-digit UAN.')).default(''),
  esiNumber: z.preprocess(digitsOnly, z.string().refine((v) => v === '' || /^\d{10}$/.test(v), 'Enter the 10-digit ESI insurance number.')).default(''),
});
const readIds = (row: { dataEncrypted: string } | null | undefined): Ids => {
  const d = row ? decryptJson<Partial<Ids>>(row.dataEncrypted) : {};
  return { uan: d.uan ?? '', esiNumber: d.esiNumber ?? '' };
};
const tail = (v: string) => (v ? `•••• ${v.slice(-4)}` : '');

/** Everyone on payroll, with the numbers recorded for them. In full for people who prepare payroll, masked for others. */
export async function listIds(user: AuthUser) {
  const full = can(user.systemRole, 'payroll:prepare');
  const today = localDate((await loadPolicy(user.organizationId)).timezone);
  const [employees, rows, settings] = await Promise.all([
    db.employee.findMany({ where: { organizationId: user.organizationId, status: { not: 'PRE_JOINING' }, OR: [{ lastWorkingDay: null }, { lastWorkingDay: { gte: today } }] }, select: { id: true, fullName: true, employeeCode: true, jobTitle: true }, orderBy: { fullName: 'asc' } }),
    db.statutoryId.findMany({ where: { organizationId: user.organizationId } }),
    loadSettings(user.organizationId),
  ]);
  const structures = await structuresAt(employees.map((e) => e.id), today);
  const byEmployee = new Map(rows.map((r) => [r.employeeId, r]));
  return {
    canEdit: full,
    items: employees.map((e) => {
      const ids = readIds(byEmployee.get(e.id));
      const row = structures.get(e.id);
      const s = row ? readStructure(row) : null;
      return {
        employee: { id: e.id, name: e.fullName, code: e.employeeCode, jobTitle: e.jobTitle },
        uan: full ? ids.uan : tail(ids.uan), esiNumber: full ? ids.esiNumber : tail(ids.esiNumber), hasUan: !!ids.uan, hasEsiNumber: !!ids.esiNumber,
        // Whether the monthly returns will ask for each number, going by their current salary.
        needsUan: !!s && s.pf && settings.pf.enabled,
        needsEsiNumber: !!s && s.esi && settings.esi.enabled && s.monthlyGross <= settings.esi.grossCeiling,
      };
    }),
  };
}

export async function saveIds(user: AuthUser, employeeId: string, input: z.infer<typeof idsInput>) {
  const employee = await db.employee.findFirst({ where: { id: employeeId, organizationId: user.organizationId }, select: { id: true, fullName: true } });
  if (!employee) throw notFound('Employee');
  // A UAN belongs to one person for life, so two people cannot share one.
  if (input.uan) {
    const others = await db.statutoryId.findMany({ where: { organizationId: user.organizationId, employeeId: { not: employeeId } } });
    if (others.some((o) => readIds(o).uan === input.uan)) throw fieldError('uan', 'This UAN is already recorded for someone else.');
  }
  const dataEncrypted = encryptJson({ uan: input.uan, esiNumber: input.esiNumber } satisfies Ids);
  const row = await db.statutoryId.upsert({ where: { employeeId }, update: { dataEncrypted, updatedById: user.id }, create: { organizationId: user.organizationId, employeeId, dataEncrypted, updatedById: user.id } });
  await audit(user, { action: 'payroll.ids_updated', entityType: 'StatutoryId', entityId: row.id, summary: `Recorded provident fund and ESI numbers for ${employee.fullName}` });
  return { uan: input.uan, esiNumber: input.esiNumber };
}

// ── Files for an approved run ──

export const OUTPUTS = {
  BANK: { label: 'Bank transfer file', file: 'bank-transfer', ext: 'csv', description: 'One row per person with their verified account, IFSC and take-home pay. Upload it to your bank\'s bulk-payment screen.' },
  PF: { label: 'Provident fund return (ECR)', file: 'pf-ecr', ext: 'txt', description: 'The text file the EPFO portal accepts for the month\'s contributions.' },
  ESI: { label: 'ESI contribution file', file: 'esi-contribution', ext: 'csv', description: 'Insured people, days paid and wages, in the columns of the ESIC monthly contribution template.' },
  PT: { label: 'Professional tax and welfare fund', file: 'professional-tax', ext: 'csv', description: 'What was deducted from each person, by state, for the state returns.' },
  TDS: { label: 'Income tax deducted', file: 'tds', ext: 'csv', description: 'Each person\'s PAN, taxable pay and tax deducted, for the challan and the quarterly return.' },
  REGISTER: { label: 'Salary register', file: 'salary-register', ext: 'csv', description: 'Every line of every payslip in one sheet, for the accounts.' },
} as const;
export type OutputKind = keyof typeof OUTPUTS;
export const outputKind = z.enum(Object.keys(OUTPUTS) as [OutputKind, ...OutputKind[]]);

const amountOf = (lines: { code: string; amount: number }[], ...codes: string[]) => round2(lines.filter((l) => codes.includes(l.code)).reduce((n, l) => n + l.amount, 0));

interface Built { rows: Cell[][]; people: number; total: number; leftOut: { name: string; reason: string }[]; warnings: string[]; text?: string }

async function gather(user: AuthUser, runId: string) {
  const run = await db.payrollRun.findFirst({ where: { id: runId, organizationId: user.organizationId } });
  if (!run) throw notFound('Payroll run');
  const slips = await db.payslip.findMany({ where: { runId }, include: { employee: { select: { id: true, fullName: true, employeeCode: true, lastWorkingDay: true, department: { select: { name: true } } } } } });
  const ids = slips.map((s) => s.employeeId);
  const [details, statutory, employer] = await Promise.all([
    db.employeeDetail.findMany({ where: { employeeId: { in: ids }, kind: { in: ['BANK_ACCOUNT', 'PAN'] }, status: 'VERIFIED' }, select: { employeeId: true, kind: true, dataEncrypted: true } }),
    db.statutoryId.findMany({ where: { employeeId: { in: ids } } }),
    loadEmployer(user.organizationId),
  ]);
  const detail = <T>(kind: 'BANK_ACCOUNT' | 'PAN') => new Map(details.filter((d) => d.kind === kind && d.dataEncrypted).map((d) => [d.employeeId, decryptJson<T>(d.dataEncrypted!)]));
  return {
    run, employer, settings: run.settings as unknown as PayrollSettings,
    bank: detail<{ holderName: string; accountNumber: string; ifsc: string }>('BANK_ACCOUNT'), pan: detail<{ number: string }>('PAN'),
    statutory: new Map(statutory.map((s) => [s.employeeId, readIds(s)])),
    people: slips.map((s) => ({ ...s.employee, data: decryptJson<PayslipData>(s.dataEncrypted) })).sort((a, b) => a.fullName.localeCompare(b.fullName)),
  };
}
type Gathered = Awaited<ReturnType<typeof gather>>;

function build(kind: OutputKind, g: Gathered): Built {
  const out: Built = { rows: [], people: 0, total: 0, leftOut: [], warnings: [] };
  const add = (row: Cell[], amount: number) => { out.rows.push(row); out.people += 1; out.total = round2(out.total + amount); };
  const label = monthLabel(g.run.month);

  if (kind === 'BANK') {
    for (const p of g.people) {
      const account = g.bank.get(p.id);
      if (p.data.net <= 0) out.leftOut.push({ name: p.fullName, reason: 'Nothing to pay this month' });
      else if (!account) out.leftOut.push({ name: p.fullName, reason: 'No verified bank account' });
      else add([account.holderName, account.accountNumber, account.ifsc, p.data.net.toFixed(2), `Salary ${label}`, p.employeeCode], p.data.net);
    }
    out.rows.unshift(['Beneficiary name', 'Account number', 'IFSC', 'Amount', 'Narration', 'Employee ID']);
    return out;
  }

  if (kind === 'PF') {
    const text: string[] = [];
    for (const p of g.people) {
      const employee = amountOf(p.data.deductions, 'PF');
      if (!employee) continue;
      const uan = g.statutory.get(p.id)?.uan;
      if (!uan) { out.leftOut.push({ name: p.fullName, reason: 'No UAN recorded' }); continue; }
      const employerShare = amountOf(p.data.employer, 'PF_ER');
      const wages = Math.round(Math.min(amountOf(p.data.earnings, 'BASIC'), g.settings.pf.wageCeiling));
      const pensionWages = Math.min(wages, g.employer.eps.wageCeiling);
      // The employer's share is split: a pension part on capped wages, and the rest to the provident fund.
      const pension = Math.min(Math.round((pensionWages * g.employer.eps.rate) / 100), employerShare);
      const row = [uan, p.fullName.replace(/#|~/g, ' ').toUpperCase(), Math.round(p.data.gross), wages, pensionWages, pensionWages, employee, pension, employerShare - pension, Math.round(p.data.lopDays), 0];
      text.push(row.join('#~#'));
      add(row, employee + employerShare);
    }
    out.text = text.length ? `${text.join('\r\n')}\r\n` : '';
    if (!g.employer.pfCode) out.warnings.push('The provident fund establishment code is not recorded under Registrations.');
    out.warnings.push('The file does not handle people over 58 or anyone outside the pension scheme. Check their rows before uploading.');
    return out;
  }

  if (kind === 'ESI') {
    for (const p of g.people) {
      const employee = amountOf(p.data.deductions, 'ESI');
      if (!employee) continue;
      const number = g.statutory.get(p.id)?.esiNumber;
      if (!number) { out.leftOut.push({ name: p.fullName, reason: 'No ESI insurance number recorded' }); continue; }
      const left = p.lastWorkingDay && isoDate(p.lastWorkingDay).slice(0, 7) === g.run.month ? isoDate(p.lastWorkingDay).split('-').reverse().join('/') : '';
      add([number, p.fullName, Math.ceil(p.data.payableDays), Math.round(amountOf(p.data.earnings, 'BASIC', 'HRA', 'ALW', 'SPECIAL')), left ? '2' : '', left], employee + amountOf(p.data.employer, 'ESI_ER'));
    }
    out.rows.unshift(['IP Number', 'IP Name', 'No of Days for which wages paid/payable during the month', 'Total Monthly Wages', 'Reason Code for Zero workings days', 'Last Working Day']);
    if (!g.employer.esiCode) out.warnings.push('The ESI employer code is not recorded under Registrations.');
    return out;
  }

  if (kind === 'PT') {
    for (const p of g.people) {
      const pt = amountOf(p.data.deductions, 'PT'), lwf = amountOf(p.data.deductions, 'LWF'), lwfEmployer = amountOf(p.data.employer, 'LWF_ER');
      if (!pt && !lwf && !lwfEmployer) continue;
      add([p.employeeCode, p.fullName, p.data.state ? (STATES[p.data.state] ?? p.data.state) : 'Not recorded', p.data.gross.toFixed(2), pt.toFixed(2), lwf.toFixed(2), lwfEmployer.toFixed(2)], pt + lwf + lwfEmployer);
    }
    out.rows.sort((a, b) => String(a[2]).localeCompare(String(b[2])) || String(a[1]).localeCompare(String(b[1])));
    out.rows.unshift(['Employee ID', 'Name', 'State', 'Gross pay', 'Professional tax', 'Welfare fund (employee)', 'Welfare fund (employer)']);
    if (g.people.some((p) => amountOf(p.data.deductions, 'PT', 'LWF') && !p.data.state)) out.warnings.push('The state is not recorded on payslips calculated before this file existed.');
    return out;
  }

  if (kind === 'TDS') {
    let withoutPan = 0;
    for (const p of g.people) {
      const tds = amountOf(p.data.deductions, 'TDS');
      if (!tds) continue;
      const pan = g.pan.get(p.id)?.number;
      if (!pan) withoutPan += 1;
      const taxable = round2(p.data.earnings.filter((l) => l.taxable !== false).reduce((n, l) => n + l.amount, 0));
      add([p.employeeCode, p.fullName, pan ?? 'PAN not verified', p.data.tax ? (p.data.tax.regime === 'OLD' ? 'Old' : 'New') : '', taxable.toFixed(2), tds.toFixed(2)], tds);
    }
    out.rows.unshift(['Employee ID', 'Name', 'PAN', 'Regime', 'Taxable pay', 'Income tax deducted']);
    if (withoutPan) out.warnings.push(`${withoutPan} ${withoutPan === 1 ? 'person has' : 'people have'} no verified PAN. The law sets a higher rate of deduction without one, and NEXORA does not apply it.`);
    if (!g.employer.tan) out.warnings.push('The TAN is not recorded under Registrations.');
    return out;
  }

  // The register: one column for every line that appears on any payslip.
  const labels = (pick: (d: PayslipData) => { label: string }[]) => [...new Set(g.people.flatMap((p) => pick(p.data).map((l) => l.label)))];
  const earn = labels((d) => d.earnings), ded = labels((d) => d.deductions), emp = labels((d) => d.employer);
  const cells = (lines: { label: string; amount: number }[], cols: string[]) => cols.map((c) => round2(lines.filter((l) => l.label === c).reduce((n, l) => n + l.amount, 0)).toFixed(2));
  for (const p of g.people) add([p.employeeCode, p.fullName, p.department?.name ?? '', p.data.payableDays, p.data.lopDays, ...cells(p.data.earnings, earn), p.data.gross.toFixed(2), ...cells(p.data.deductions, ded), p.data.totalDeductions.toFixed(2), p.data.net.toFixed(2), ...cells(p.data.employer, emp)], p.data.net);
  out.rows.unshift(['Employee ID', 'Name', 'Department', 'Days paid', 'Unpaid days', ...earn, 'Gross pay', ...ded, 'Total deductions', 'Take-home pay', ...emp]);
  return out;
}

const NOT_APPROVED = 'These files are produced once the run is approved, so they always match what was approved.';

/** What each file would hold, and who is left out of it and why. No file contents. */
export async function runOutputs(user: AuthUser, runId: string) {
  const g = await gather(user, runId);
  const available = g.run.status === 'APPROVED' || g.run.status === 'PAID';
  return {
    available, reason: available ? null : NOT_APPROVED, month: g.run.month,
    files: (Object.keys(OUTPUTS) as OutputKind[]).map((kind) => {
      const b = build(kind, g);
      return { kind, label: OUTPUTS[kind].label, description: OUTPUTS[kind].description, fileName: `${OUTPUTS[kind].file}-${g.run.month}.${OUTPUTS[kind].ext}`, people: b.people, total: b.total, leftOut: b.leftOut, warnings: b.warnings };
    }),
  };
}

export async function downloadOutput(user: AuthUser, runId: string, kind: OutputKind) {
  const g = await gather(user, runId);
  if (g.run.status !== 'APPROVED' && g.run.status !== 'PAID') throw conflict(NOT_APPROVED);
  const b = build(kind, g);
  if (!b.people) throw conflict(`Nobody belongs in the ${OUTPUTS[kind].label.toLowerCase()} for ${monthLabel(g.run.month)}.`);
  await log(user, 'output_downloaded', 'PayrollRun', runId, `${user.name} produced the ${OUTPUTS[kind].label.toLowerCase()} for ${monthLabel(g.run.month)}`, { file: kind, rows: b.people });
  const text = kind === 'PF' ? b.text! : csv(b.rows);
  return { data: Buffer.from(text, 'utf8'), fileName: `${OUTPUTS[kind].file}-${g.run.month}.${OUTPUTS[kind].ext}`, mime: kind === 'PF' ? 'text/plain; charset=utf-8' : 'text/csv; charset=utf-8' };
}

// ── Payslip PDF ──

const dayLabel = (d: Date | string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(d));
const maskedOf = (rows: { kind: string; masked: unknown }[], kind: string, field: string) => ((rows.find((r) => r.kind === kind)?.masked ?? {}) as Record<string, string>)[field] ?? null;

/** The same payslip the screen shows, with the same access rule, as a PDF. */
export async function payslipFile(user: AuthUser, id: string) {
  const p = await getPayslip(user, id); // scoped and, for someone else's, recorded
  const [details, ids, employer] = await Promise.all([
    db.employeeDetail.findMany({ where: { employeeId: p.employee.id, kind: { in: ['BANK_ACCOUNT', 'PAN'] }, status: 'VERIFIED' }, select: { kind: true, masked: true } }),
    db.statutoryId.findUnique({ where: { employeeId: p.employee.id } }),
    loadEmployer(user.organizationId),
  ]);
  const uan = readIds(ids).uan;
  const data = await payslipPdf({
    organization: employer.legalName || p.organization, address: employer.address || null, monthLabel: monthLabel(p.month), draft: !p.released,
    status: p.runStatus === 'PAID' && p.paidAt ? `Paid on ${dayLabel(p.paidAt)}` : p.released ? 'Approved, payment pending' : null,
    identity: [
      ['Employee', p.employee.name], ['Employee ID', p.employee.code], ['Job title', p.employee.jobTitle], ['Department', p.employee.department ?? 'Not recorded'],
      ['Location', p.employee.location], ['Joined', dayLabel(p.employee.joiningDate)], ['Days paid', `${p.payableDays} of ${p.calendarDays}`], ['Unpaid days', String(p.lopDays)],
      // Masked, as everywhere else: a payslip gets forwarded to banks and landlords.
      ['PAN', maskedOf(details, 'PAN', 'number') ?? 'Not verified'], ['Bank account', maskedOf(details, 'BANK_ACCOUNT', 'accountNumber')?.replace(/•/g, 'x') ?? 'Not verified'], ['UAN', uan || 'Not recorded'], ['Employer PF code', employer.pfCode || 'Not recorded'],
    ].map(([k, v]) => [k!, v!.replace(/•/g, 'x')] as [string, string]),
    earnings: p.earnings, deductions: p.deductions, employer: p.employer, gross: p.gross, totalDeductions: p.totalDeductions, net: p.net,
    tax: p.tax ? { ...p.tax, thisMonth: amountOf(p.deductions, 'TDS') } : null,
  });
  return { data, fileName: `payslip-${p.month}-${p.employee.code.replace(/[^\w-]+/g, '_')}.pdf` };
}

// ── The year: tax statement and Form 16 ──

const fyParam = z.string().regex(/^\d{4}-\d{2}$/, 'Choose a financial year.').refine((v) => Number(v.slice(5)) === (Number(v.slice(0, 4)) + 1) % 100, 'Choose a financial year.');
export const yearParam = fyParam;
const monthsOf = (fy: string) => Array.from({ length: 12 }, (_, i) => isoDate(new Date(Date.UTC(Number(fy.slice(0, 4)), 3 + i, 1))).slice(0, 7));

/** `me` is the signed-in person. Anyone else's needs payroll:view. */
async function person(user: AuthUser, idOrMe: string) {
  const employeeId = idOrMe === 'me' ? user.employeeId : idOrMe;
  const own = !!employeeId && employeeId === user.employeeId;
  if (!employeeId || (!own && !can(user.systemRole, 'payroll:view'))) throw notFound('Employee');
  const employee = await db.employee.findFirst({ where: { id: employeeId, organizationId: user.organizationId }, select: { id: true, fullName: true, employeeCode: true, jobTitle: true, joiningDate: true } });
  if (!employee) throw notFound('Employee');
  return { employee, own };
}

/** The financial years someone has payslips or a Form 16 for, newest first. */
export async function taxYears(user: AuthUser, idOrMe: string) {
  if (idOrMe === 'me' && !user.employeeId) return { linked: false as const, canUpload: false, items: [] };
  const { employee } = await person(user, idOrMe);
  const [slips, certificates] = await Promise.all([
    db.payslip.findMany({ where: { employeeId: employee.id, released: true }, select: { month: true } }),
    db.taxCertificate.findMany({ where: { employeeId: employee.id }, select: { financialYear: true, fileName: true, fileSize: true, createdAt: true } }),
  ]);
  const months = new Map<string, number>();
  for (const s of slips) { const fy = financialYear(s.month).label; months.set(fy, (months.get(fy) ?? 0) + 1); }
  const years = [...new Set([...months.keys(), ...certificates.map((c) => c.financialYear)])].sort().reverse();
  return {
    linked: true as const, canUpload: can(user.systemRole, 'payroll:prepare'),
    items: years.map((fy) => {
      const c = certificates.find((x) => x.financialYear === fy);
      return { financialYear: fy, payslips: months.get(fy) ?? 0, form16: c ? { name: c.fileName, size: c.fileSize, uploadedAt: c.createdAt } : null };
    }),
  };
}

/** A statement of the year's pay and tax from approved payslips. Not Form 16, and it says so. */
export async function taxStatement(user: AuthUser, idOrMe: string, fy: string) {
  const { employee, own } = await person(user, idOrMe);
  const slips = await db.payslip.findMany({ where: { employeeId: employee.id, released: true, month: { in: monthsOf(fy) } }, orderBy: { month: 'asc' }, select: { month: true, dataEncrypted: true } });
  if (!slips.length) throw notFound('Payslips for that financial year');
  const [employer, organization, pan, previous, policy] = await Promise.all([
    loadEmployer(user.organizationId),
    db.organization.findUniqueOrThrow({ where: { id: user.organizationId }, select: { name: true } }),
    db.employeeDetail.findFirst({ where: { employeeId: employee.id, kind: 'PAN', status: 'VERIFIED' }, select: { kind: true, masked: true } }),
    previousEmployer(employee.id, fy),
    loadPolicy(user.organizationId),
  ]);
  if (!own) await audit(user, { action: 'payroll.tax_statement_viewed', entityType: 'Employee', entityId: employee.id, summary: `${user.name} produced ${employee.fullName}'s tax statement for ${fy}` });
  const rows = slips.map((s) => ({ month: s.month, d: decryptJson<PayslipData>(s.dataEncrypted) }));
  const last = rows.at(-1)!;
  const startYear = Number(fy.slice(0, 4));
  const data = await statementPdf({
    financialYear: fy, assessmentYear: `${startYear + 1}-${String((startYear + 2) % 100).padStart(2, '0')}`,
    employer: [['Name', employer.legalName || organization.name], ['TAN', employer.tan || 'Not recorded'], ['PAN', employer.pan || 'Not recorded'], ['Address', employer.address || 'Not recorded']],
    employee: [['Name', employee.fullName], ['Employee ID', employee.employeeCode], ['PAN', (pan ? maskedOf([pan], 'PAN', 'number') : null)?.replace(/•/g, 'x') ?? 'Not verified'], ['Joined', dayLabel(employee.joiningDate)]],
    months: rows.map(({ month, d }) => ({ label: monthLabel(month), taxable: round2(d.earnings.filter((l) => l.taxable !== false).reduce((n, l) => n + l.amount, 0)), pf: amountOf(d.deductions, 'PF'), pt: amountOf(d.deductions, 'PT'), tds: amountOf(d.deductions, 'TDS') })),
    previous,
    working: last.d.tax ? { ...last.d.tax, asOf: monthLabel(last.month) } : null,
    generatedOn: dayLabel(localDate(policy.timezone)),
  });
  return { data, fileName: `tax-statement-${fy}-${employee.employeeCode.replace(/[^\w-]+/g, '_')}.pdf` };
}

/** Keeps the Form 16 the employer was issued, for the employee to download. */
export async function uploadCertificate(user: AuthUser, employeeId: string, fy: string, file: { filename: string; mimetype: string; buffer: Buffer }) {
  const { employee } = await person(user, employeeId);
  const name = file.filename.replace(/[^\w.\- ]+/g, '_').slice(-100) || 'form16.pdf';
  if (file.mimetype !== 'application/pdf' || !name.toLowerCase().endsWith('.pdf')) throw badRequest('Upload the Form 16 as a PDF.');
  if (file.buffer.length === 0) throw badRequest('This file is empty.');
  if (file.buffer.subarray(0, 5).toString('latin1') !== '%PDF-') throw badRequest('This file is not a PDF. Download it from the portal again and retry.');
  // A year they were never paid in is almost certainly the wrong year or the wrong person.
  if (!(await db.payslip.count({ where: { employeeId: employee.id, released: true, month: { in: monthsOf(fy) } } }))) throw conflict(`${employee.fullName} has no approved payslips in ${fy}. Check the year and the person.`);
  const key = newStorageKey(user.organizationId);
  await storage.put(key, file.buffer);
  const before = await db.taxCertificate.findUnique({ where: { employeeId_financialYear: { employeeId: employee.id, financialYear: fy } }, select: { fileKey: true } });
  try {
    const data = { fileKey: key, fileName: name, fileSize: file.buffer.length, uploadedById: user.id };
    const row = await db.taxCertificate.upsert({ where: { employeeId_financialYear: { employeeId: employee.id, financialYear: fy } }, update: { ...data, createdAt: new Date() }, create: { organizationId: user.organizationId, employeeId: employee.id, financialYear: fy, ...data } });
    await audit(user, { action: 'payroll.form16_uploaded', entityType: 'TaxCertificate', entityId: row.id, summary: `Uploaded the Form 16 for ${fy} for ${employee.fullName}` });
  } catch (err) {
    await storage.remove(key).catch(() => {});
    throw err;
  }
  if (before) await storage.remove(before.fileKey).catch(() => {});
  const login = await db.user.findFirst({ where: { employeeId: employee.id, isActive: true }, select: { id: true } });
  if (login && login.id !== user.id) await notify(user.organizationId, [{ userId: login.id, type: 'PAYSLIP_AVAILABLE', title: `Your Form 16 for ${fy} is available`, link: '/pay/tax', dedupeKey: `form16:${employee.id}:${fy}:${key}` }]);
  return { financialYear: fy, form16: { name, size: file.buffer.length } };
}

export async function readCertificate(user: AuthUser, idOrMe: string, fy: string) {
  const { employee, own } = await person(user, idOrMe);
  const row = await db.taxCertificate.findUnique({ where: { employeeId_financialYear: { employeeId: employee.id, financialYear: fy } } });
  if (!row) throw notFound('Form 16');
  if (!own) await audit(user, { action: 'payroll.form16_viewed', entityType: 'TaxCertificate', entityId: row.id, summary: `${user.name} opened ${employee.fullName}'s Form 16 for ${fy}` });
  return { data: await storage.read(row.fileKey), fileName: row.fileName };
}

export async function removeCertificate(user: AuthUser, employeeId: string, fy: string) {
  const { employee } = await person(user, employeeId);
  const row = await db.taxCertificate.findUnique({ where: { employeeId_financialYear: { employeeId: employee.id, financialYear: fy } } });
  if (!row) throw notFound('Form 16');
  await db.taxCertificate.delete({ where: { id: row.id } });
  await storage.remove(row.fileKey).catch(() => {});
  await audit(user, { action: 'payroll.form16_removed', entityType: 'TaxCertificate', entityId: row.id, summary: `Removed the Form 16 for ${fy} for ${employee.fullName}` });
}
