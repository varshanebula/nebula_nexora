import { z } from 'zod';

/**
 * Pay calculation. Pure: the same inputs always give the same payslip.
 *
 * Statutory amounts (provident fund, ESI, professional tax, income tax) are
 * calculated from configurable rates. They are estimates: the rules vary by
 * state and year and have exceptions this does not model. A payroll
 * professional must confirm them before real salaries are paid.
 */

const rate = z.number().min(0).max(100);
const money = z.number().min(0).max(1_000_000_000);
export const settingsInput = z.object({
  /** Basic pay as a share of monthly gross. */
  basicPercent: rate.min(10).max(100),
  /** House rent allowance as a share of basic. The remainder of gross is a special allowance. */
  hraPercentOfBasic: rate,
  pf: z.object({ enabled: z.boolean(), employeeRate: rate, employerRate: rate, wageCeiling: money }),
  esi: z.object({ enabled: z.boolean(), employeeRate: rate, employerRate: rate, grossCeiling: money }),
  /** Professional tax by monthly gross. The last slab has no upper limit. */
  pt: z.object({ enabled: z.boolean(), slabs: z.array(z.object({ upTo: money.nullable(), amount: money })).min(1).max(10) }),
  /** Income tax, projected from twelve months at the current gross. */
  tds: z.object({ enabled: z.boolean(), standardDeduction: money, rebateLimit: money, cessRate: rate, slabs: z.array(z.object({ upTo: money.nullable(), rate })).min(1).max(12) }),
  /** Income tax under the old regime, which allows the deductions people declare. `tds` above is the new regime. */
  tdsOld: z.object({ standardDeduction: money, rebateLimit: money, cessRate: rate, slabs: z.array(z.object({ upTo: money.nullable(), rate })).min(1).max(12) })
    .default({ standardDeduction: 50_000, rebateLimit: 500_000, cessRate: 4, slabs: [{ upTo: 250_000, rate: 0 }, { upTo: 500_000, rate: 5 }, { upTo: 1_000_000, rate: 20 }, { upTo: null, rate: 30 }] }),
  /** The regime used for someone who has not chosen. */
  defaultRegime: z.enum(['NEW', 'OLD']).default('NEW'),
  /** Old regime: the most that counts under each heading in a year. */
  taxLimits: z.object({ c80: money, d80: money, nps: money, homeLoanInterest: money }).default({ c80: 150_000, d80: 25_000, nps: 50_000, homeLoanInterest: 200_000 }),
  /** Old regime: the share of basic pay that caps the rent exemption, in a metro city and elsewhere. */
  hraExemption: z.object({ metroPercent: rate, otherPercent: rate }).default({ metroPercent: 50, otherPercent: 40 }),
  /** From this calendar month until March, only amounts payroll has verified against proof count. */
  proofsFromMonth: z.number().int().min(1).max(12).default(1),
  /** Whether days marked absent in attendance are unpaid. Unpaid leave always is. */
  lopFromAbsence: z.boolean(),
  /** Unused leave paid out on leaving: a day is worth basic (or gross) pay divided by this many days. */
  encashment: z.object({ basis: z.enum(['BASIC', 'GROSS']), divisor: z.number().int().min(20).max(31) }).default({ basis: 'BASIC', divisor: 30 }),
  /** Gratuity on leaving after the qualifying number of completed years. */
  gratuity: z.object({ enabled: z.boolean(), minYears: z.number().int().min(0).max(40) }).default({ enabled: true, minYears: 5 }),
  /** Allowances paid out of gross after basic and HRA. Whatever is left is the special allowance. */
  allowances: z.array(z.object({ label: z.string().trim().min(2, 'Name the allowance.').max(40), kind: z.enum(['FIXED', 'PERCENT_OF_BASIC']), value: money })).max(6).default([]),
  /** What the organisation counts as cost-to-company on top of gross pay. */
  ctc: z.object({ employerPf: z.boolean(), employerEsi: z.boolean(), gratuity: z.boolean() }).default({ employerPf: true, employerEsi: true, gratuity: true }),
}).refine((s) => s.basicPercent * (1 + s.hraPercentOfBasic / 100) <= 100, { path: ['hraPercentOfBasic'], message: 'Basic plus HRA cannot exceed the gross.' });
export type PayrollSettings = z.infer<typeof settingsInput>;

export const DEFAULT_SETTINGS: PayrollSettings = {
  basicPercent: 40,
  hraPercentOfBasic: 50,
  pf: { enabled: true, employeeRate: 12, employerRate: 12, wageCeiling: 15_000 },
  esi: { enabled: true, employeeRate: 0.75, employerRate: 3.25, grossCeiling: 21_000 },
  pt: { enabled: true, slabs: [{ upTo: 25_000, amount: 0 }, { upTo: null, amount: 200 }] },
  tds: {
    enabled: true, standardDeduction: 75_000, rebateLimit: 1_200_000, cessRate: 4,
    slabs: [{ upTo: 400_000, rate: 0 }, { upTo: 800_000, rate: 5 }, { upTo: 1_200_000, rate: 10 }, { upTo: 1_600_000, rate: 15 }, { upTo: 2_000_000, rate: 20 }, { upTo: 2_400_000, rate: 25 }, { upTo: null, rate: 30 }],
  },
  tdsOld: { standardDeduction: 50_000, rebateLimit: 500_000, cessRate: 4, slabs: [{ upTo: 250_000, rate: 0 }, { upTo: 500_000, rate: 5 }, { upTo: 1_000_000, rate: 20 }, { upTo: null, rate: 30 }] },
  defaultRegime: 'NEW',
  taxLimits: { c80: 150_000, d80: 25_000, nps: 50_000, homeLoanInterest: 200_000 },
  hraExemption: { metroPercent: 50, otherPercent: 40 },
  proofsFromMonth: 1,
  lopFromAbsence: true,
  encashment: { basis: 'BASIC', divisor: 30 },
  gratuity: { enabled: true, minYears: 5 },
  allowances: [],
  ctc: { employerPf: true, employerEsi: true, gratuity: true },
};

/** Indian states and union territories, by the code used for payroll rules. */
export const STATES: Record<string, string> = {
  AN: 'Andaman and Nicobar Islands', AP: 'Andhra Pradesh', AR: 'Arunachal Pradesh', AS: 'Assam', BR: 'Bihar', CH: 'Chandigarh', CG: 'Chhattisgarh',
  DN: 'Dadra and Nagar Haveli and Daman and Diu', DL: 'Delhi', GA: 'Goa', GJ: 'Gujarat', HR: 'Haryana', HP: 'Himachal Pradesh', JK: 'Jammu and Kashmir',
  JH: 'Jharkhand', KA: 'Karnataka', KL: 'Kerala', LA: 'Ladakh', LD: 'Lakshadweep', MP: 'Madhya Pradesh', MH: 'Maharashtra', MN: 'Manipur', ML: 'Meghalaya',
  MZ: 'Mizoram', NL: 'Nagaland', OD: 'Odisha', PY: 'Puducherry', PB: 'Punjab', RJ: 'Rajasthan', SK: 'Sikkim', TN: 'Tamil Nadu', TS: 'Telangana', TR: 'Tripura',
  UP: 'Uttar Pradesh', UK: 'Uttarakhand', WB: 'West Bengal',
};
export const stateCode = z.string().refine((c) => c in STATES, 'Choose a state.');

const monthNo = z.number().int().min(1).max(12);
/**
 * One state's rules. Professional tax and the labour welfare fund are the two
 * deductions that depend on where someone works; everything else is national.
 */
export const stateRulesInput = z.object({
  pt: z.object({
    enabled: z.boolean(),
    /** MONTHLY: slabs are on the month's pay. HALF_YEARLY: slabs are on six months at the current gross (April to September, October to March). */
    frequency: z.enum(['MONTHLY', 'HALF_YEARLY']),
    /** The last slab has no upper limit. `monthAmounts` replaces the amount in named months (a different February, for example). */
    slabs: z.array(z.object({ upTo: money.nullable(), amount: money, monthAmounts: z.array(z.object({ month: monthNo, amount: money })).max(12).default([]) })).min(1).max(12),
    /** HALF_YEARLY only: the months in which it is deducted. A half-year's tax is split evenly over its deduction months. */
    deductIn: z.array(monthNo).max(12).default([]),
  }).refine((p) => !p.enabled || p.frequency === 'MONTHLY' || p.deductIn.length > 0, { path: ['deductIn'], message: 'Choose the months in which it is deducted.' })
    .refine((p) => p.slabs.at(-1)?.upTo === null && p.slabs.slice(0, -1).every((x, i, a) => x.upTo !== null && (i === 0 || x.upTo > (a[i - 1]!.upTo ?? 0))), { path: ['slabs'], message: 'Slabs must rise, and the last one must have no upper limit.' }),
  lwf: z.object({ enabled: z.boolean(), employee: money, employer: money, months: z.array(monthNo).max(12).default([]) })
    .refine((l) => !l.enabled || l.months.length > 0, { path: ['months'], message: 'Choose the months in which it is deducted.' }),
});
export type StateRules = z.infer<typeof stateRulesInput>;

const firstHalf = (month: number) => month >= 4 && month <= 9;
/** Professional tax for one month under a state's rules. */
export function professionalTax(pt: StateRules['pt'], earned: number, monthlyGross: number, month: number): number {
  if (!pt.enabled || earned <= 0) return 0;
  const pick = (base: number) => pt.slabs.find((x) => x.upTo === null || base <= x.upTo) ?? pt.slabs.at(-1)!;
  if (pt.frequency === 'MONTHLY') {
    const slab = pick(earned);
    return slab.monthAmounts.find((m) => m.month === month)?.amount ?? slab.amount;
  }
  if (!pt.deductIn.includes(month)) return 0;
  const inThisHalf = pt.deductIn.filter((m) => firstHalf(m) === firstHalf(month)).length;
  return Math.round(pick(monthlyGross * 6).amount / inThisHalf);
}

export const structureInput = z.object({
  monthlyGross: z.number().min(1, 'Enter the monthly gross.').max(100_000_000).multipleOf(0.01),
  /** Overrides the organisation's split for this person. */
  basicPercent: rate.min(10).max(100).nullish().transform((v) => v ?? null),
  // Which statutory deductions apply to this person (for example, none for someone employed abroad).
  pf: z.boolean().default(true),
  esi: z.boolean().default(true),
  pt: z.boolean().default(true),
  tds: z.boolean().default(true),
  /** The yearly cost-to-company this gross was worked out from. Kept for the record; pay is calculated from the gross. */
  annualCtc: money.nullish().transform((v) => v ?? null),
  /** The state whose rules apply when it is not the state of the work location (someone working remotely, for example). */
  state: stateCode.nullish().transform((v) => v ?? null),
});
export type Structure = z.infer<typeof structureInput>;

export interface Line {
  code: string;
  label: string;
  amount: number;
  /** False for money that is not income, such as a repaid expense. */
  taxable?: false;
}

export type TaxRegime = 'NEW' | 'OLD';
/** What someone has declared for the year, already reduced to what counts today (see tax.ts). */
export interface Declared { c80: number; d80: number; nps: number; homeLoanInterest: number; other: number; annualRent: number; metro: boolean }
export const NOTHING_DECLARED: Declared = { c80: 0, d80: 0, nps: 0, homeLoanInterest: 0, other: 0, annualRent: 0, metro: false };

/** Everything outside this month that the year's tax depends on. */
export interface TaxContext {
  regime: TaxRegime;
  /** Months of the financial year after this one in which they are still expected to be paid. */
  monthsAfter: number;
  /** Actually paid earlier this financial year: payslips here, plus a previous employer. */
  soFar: { taxable: number; tds: number; basic: number; hra: number; pf: number; pt: number };
  /** Months of this year they were employed but paid outside this system. Assumed paid at today's salary, with their share of the year's tax already deducted. */
  assumedMonths: number;
  declared: Declared;
}

/** How a month's income tax was arrived at, kept on the payslip so it can be checked. */
export interface TaxWorking {
  regime: TaxRegime;
  /** Expected income for the whole financial year. */
  income: number;
  /** What comes off before tax: the standard deduction, then (old regime) each exemption that counts. */
  reductions: { label: string; amount: number }[];
  taxableIncome: number;
  taxForYear: number;
  alreadyDeducted: number;
  /** Months the remaining tax is spread over, including this one. */
  monthsLeft: number;
  assumedMonths: number;
}
export interface PayslipData {
  monthlyGross: number;
  calendarDays: number;
  payableDays: number;
  lopDays: number;
  earnings: Line[];
  deductions: Line[];
  /** Paid by the employer on top of gross. Not part of take-home pay. */
  employer: Line[];
  gross: number;
  totalDeductions: number;
  net: number;
  employerCost: number;
  loanRepayments: { loanId: string; amount: number }[];
  /** Present when tax was worked out from the year so far (monthly runs), absent on older payslips. */
  tax?: TaxWorking;
  /** The state whose rules applied, for the state returns. Null when none did; absent on older payslips. */
  state?: string | null;
}

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const pct = (amount: number, percent: number) => (amount * percent) / 100;

/** A full month's fixed pay, split into components. Allowances never push the total past the gross. */
export function monthlyComponents(structure: Pick<Structure, 'monthlyGross' | 'basicPercent'>, settings: PayrollSettings) {
  const basic = round2(pct(structure.monthlyGross, structure.basicPercent ?? settings.basicPercent));
  const hra = Math.min(round2(pct(basic, settings.hraPercentOfBasic)), round2(structure.monthlyGross - basic));
  let left = round2(structure.monthlyGross - basic - hra);
  const allowances = (settings.allowances ?? []).map((al) => {
    const amount = Math.min(left, round2(al.kind === 'FIXED' ? al.value : pct(basic, al.value)));
    left = round2(left - amount);
    return { label: al.label, amount };
  }).filter((al) => al.amount > 0);
  return { basic, hra, allowances, special: left };
}

/** The employer's costs that an organisation may count inside cost-to-company, for a full month at this gross. */
export function ctcParts(structure: Pick<Structure, 'monthlyGross' | 'basicPercent' | 'pf' | 'esi'>, settings: PayrollSettings) {
  const { basic } = monthlyComponents(structure, settings);
  const employerPf = settings.ctc.employerPf && settings.pf.enabled && structure.pf ? Math.round(pct(Math.min(basic, settings.pf.wageCeiling), settings.pf.employerRate)) : 0;
  const employerEsi = settings.ctc.employerEsi && settings.esi.enabled && structure.esi && structure.monthlyGross <= settings.esi.grossCeiling ? Math.ceil(pct(structure.monthlyGross, settings.esi.employerRate)) : 0;
  // Fifteen days of basic for each year, on a 26-day month, set aside monthly.
  const gratuity = settings.ctc.gratuity && settings.gratuity.enabled ? round2((basic * 15) / 26 / 12) : 0;
  return { employerPf, employerEsi, gratuity, monthlyCtc: round2(structure.monthlyGross + employerPf + employerEsi + gratuity) };
}

/**
 * The monthly gross that makes a yearly cost-to-company, given what the organisation counts in it.
 * Found by search, because employer contributions have ceilings. Rounded down to a whole rupee, so
 * the stated CTC is never exceeded.
 */
export function grossFromCtc(annualCtc: number, structure: Pick<Structure, 'basicPercent' | 'pf' | 'esi'>, settings: PayrollSettings) {
  const target = annualCtc / 12;
  const cost = (g: number) => ctcParts({ ...structure, monthlyGross: g }, settings).monthlyCtc;
  let lo = 0, hi = target;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (cost(mid) > target) hi = mid; else lo = mid;
  }
  let monthlyGross = Math.floor(lo);
  // Employer ESI stops above its ceiling, so a gross just over it can cost less than one just under.
  while (monthlyGross > 0 && cost(monthlyGross) > target + 0.5) monthlyGross -= 1;
  return { monthlyGross, ...ctcParts({ ...structure, monthlyGross }, settings) };
}

/** Income tax for a year at this gross, including cess. Zero at or below the rebate limit. */
export function annualTax(annualGross: number, tds: Pick<PayrollSettings['tds'], 'standardDeduction' | 'rebateLimit' | 'cessRate' | 'slabs'>): number {
  const taxable = Math.max(0, annualGross - tds.standardDeduction);
  if (taxable <= tds.rebateLimit) return 0;
  let tax = 0;
  let floor = 0;
  for (const slab of tds.slabs) {
    const ceiling = slab.upTo ?? Infinity;
    if (taxable > floor) tax += pct(Math.min(taxable, ceiling) - floor, slab.rate);
    floor = ceiling;
  }
  return round2(tax * (1 + tds.cessRate / 100));
}

/**
 * Income tax for this month, from the whole year: what has been paid, what this month pays,
 * what the remaining months are expected to pay, less what the regime allows, less tax already
 * deducted, spread over the months left. A raise, a bonus or a verified proof therefore
 * corrects itself over the rest of the year instead of being ignored.
 */
export function taxForMonth(args: {
  structure: Structure; settings: PayrollSettings; ctx: TaxContext;
  /** This month's figures, already calculated. */
  now: { taxable: number; basic: number; hra: number; pf: number; pt: number };
}): { amount: number; working: TaxWorking } {
  const { structure, settings, ctx, now } = args;
  const full = monthlyComponents(structure, settings);
  const pfFull = settings.pf.enabled && structure.pf ? Math.round(pct(Math.min(full.basic, settings.pf.wageCeiling), settings.pf.employeeRate)) : 0;
  // Months not on record here: those still to come, and those paid before this system was used.
  const unseen = ctx.monthsAfter + ctx.assumedMonths;
  const income = round2(ctx.soFar.taxable + now.taxable + unseen * structure.monthlyGross);
  const rules = ctx.regime === 'OLD' ? settings.tdsOld : settings.tds;
  const reductions: TaxWorking['reductions'] = [{ label: 'Standard deduction', amount: Math.min(rules.standardDeduction, income) }];
  if (ctx.regime === 'OLD') {
    const d = ctx.declared, cap = settings.taxLimits;
    const basicYear = ctx.soFar.basic + now.basic + unseen * full.basic;
    const hraYear = ctx.soFar.hra + now.hra + unseen * full.hra;
    const pfYear = ctx.soFar.pf + now.pf + unseen * pfFull;
    const add = (label: string, amount: number) => { if (amount > 0) reductions.push({ label, amount: round2(amount) }); };
    // The least of: HRA received, rent paid above a tenth of basic, and the city's share of basic.
    if (d.annualRent > 0) add('House rent exemption', Math.max(0, Math.min(hraYear, d.annualRent - basicYear * 0.1, pct(basicYear, d.metro ? settings.hraExemption.metroPercent : settings.hraExemption.otherPercent))));
    add('Professional tax paid', ctx.soFar.pt + now.pt);
    add('Section 80C, including provident fund', Math.min(cap.c80, d.c80 + pfYear));
    add('Section 80D, medical insurance', Math.min(cap.d80, d.d80));
    add('Section 80CCD(1B), pension scheme', Math.min(cap.nps, d.nps));
    add('Home loan interest', Math.min(cap.homeLoanInterest, d.homeLoanInterest));
    add('Other verified deductions', d.other);
  }
  const extra = reductions.slice(1).reduce((n, r) => n + r.amount, 0);
  const taxForYear = annualTax(Math.max(0, income - extra), rules);
  // Months paid elsewhere are taken to have had their share of this tax deducted.
  const assumedShare = income > 0 ? (ctx.assumedMonths * structure.monthlyGross) / income : 0;
  const alreadyDeducted = round2(ctx.soFar.tds + taxForYear * assumedShare);
  const monthsLeft = ctx.monthsAfter + 1;
  return {
    amount: Math.max(0, Math.round((taxForYear - alreadyDeducted) / monthsLeft)),
    working: { regime: ctx.regime, income, reductions, taxableIncome: round2(Math.max(0, income - reductions.reduce((n, r) => n + r.amount, 0))), taxForYear, alreadyDeducted, monthsLeft, assumedMonths: round2(ctx.assumedMonths) },
  };
}

/** A stretch of the month paid on one salary. */
export interface PayPart {
  structure: Structure;
  /** Calendar days in the month covered by this salary. */
  employedDays: number;
  lopDays: number;
}

export interface PayInput {
  /** The salary in force at the end of the month. It decides which deductions apply. */
  structure: Structure;
  settings: PayrollSettings;
  calendarDays: number;
  /** Calendar days in the month the person was employed. */
  employedDays: number;
  /** Unpaid days: unpaid leave, plus absences if the settings say so. */
  lopDays: number;
  adjustments: { label: string; amount: number; isEarning: boolean; taxable?: boolean }[];
  loans: { id: string; label: string; emi: number; outstanding: number }[];
  /** The year so far. Given for monthly runs; left out, tax is a twelfth of a year at this salary (previews). */
  tax?: TaxContext;
  /** When the salary changed during the month: each stretch with its own days. Replaces employedDays and lopDays above. */
  parts?: PayPart[];
  /** 1 to 12. Needed for state rules that differ by month. */
  month?: number;
  /** The rules of the state the person works in. Null: no state is known, so nothing is deducted. Left out: the organisation-wide slab (older runs). */
  stateRules?: StateRules | null;
}

export function computePayslip(input: PayInput): PayslipData {
  const { structure, settings } = input;
  const parts = input.parts?.length ? input.parts : [{ structure, employedDays: input.employedDays, lopDays: input.lopDays }];
  let payableDays = 0, lopDays = 0, basicRaw = 0, hraRaw = 0, fixedRaw = 0, taxRaw = 0;
  const allowanceRaw = new Map<string, number>();
  for (const part of parts) {
    const days = Math.max(0, Math.min(part.employedDays, input.calendarDays) - part.lopDays);
    const factor = input.calendarDays ? days / input.calendarDays : 0;
    const full = monthlyComponents(part.structure, settings);
    payableDays += days;
    lopDays += part.lopDays;
    basicRaw += full.basic * factor;
    hraRaw += full.hra * factor;
    fixedRaw += part.structure.monthlyGross * factor;
    for (const al of full.allowances) allowanceRaw.set(al.label, (allowanceRaw.get(al.label) ?? 0) + al.amount * factor);
    // A twelfth of the year's projected tax at this salary, in proportion to the days paid on it.
    taxRaw += (annualTax(part.structure.monthlyGross * 12, settings.tds) / 12) * factor;
  }
  payableDays = round2(payableDays);

  const basic = round2(basicRaw);
  const hra = round2(hraRaw);
  const earnedFixed = round2(fixedRaw);
  const allowances = [...allowanceRaw].map(([label, amount]) => ({ code: 'ALW', label, amount: round2(amount) }));
  const earnings: Line[] = [
    { code: 'BASIC', label: 'Basic pay', amount: basic },
    { code: 'HRA', label: 'House rent allowance', amount: hra },
    ...allowances,
    { code: 'SPECIAL', label: 'Special allowance', amount: round2(earnedFixed - basic - hra - allowances.reduce((n, l) => n + l.amount, 0)) }, // takes the rounding remainder
    ...input.adjustments.filter((a) => a.isEarning).map((a): Line => ({ code: 'ADJ', label: a.label, amount: round2(a.amount), ...(a.taxable === false ? { taxable: false as const } : {}) })),
  ].filter((l) => l.amount !== 0);
  const gross = round2(earnings.reduce((n, l) => n + l.amount, 0));

  const deductions: Line[] = [];
  const employer: Line[] = [];
  if (settings.pf.enabled && structure.pf && basic > 0) {
    const wage = Math.min(basic, settings.pf.wageCeiling);
    deductions.push({ code: 'PF', label: 'Provident fund', amount: Math.round(pct(wage, settings.pf.employeeRate)) });
    employer.push({ code: 'PF_ER', label: 'Provident fund (employer)', amount: Math.round(pct(wage, settings.pf.employerRate)) });
  }
  // Eligibility is judged on the full month's gross, the contribution on what was earned.
  if (settings.esi.enabled && structure.esi && structure.monthlyGross <= settings.esi.grossCeiling && earnedFixed > 0) {
    deductions.push({ code: 'ESI', label: 'Employee state insurance', amount: Math.ceil(pct(earnedFixed, settings.esi.employeeRate)) });
    employer.push({ code: 'ESI_ER', label: 'Employee state insurance (employer)', amount: Math.ceil(pct(earnedFixed, settings.esi.employerRate)) });
  }
  if (structure.pt && earnedFixed > 0) {
    if (input.stateRules === undefined) {
      if (settings.pt.enabled) {
        const slab = settings.pt.slabs.find((x) => x.upTo === null || earnedFixed <= x.upTo) ?? settings.pt.slabs.at(-1)!;
        if (slab.amount > 0) deductions.push({ code: 'PT', label: 'Professional tax', amount: slab.amount });
      }
    } else if (input.stateRules) {
      const month = input.month ?? 1;
      const tax = professionalTax(input.stateRules.pt, earnedFixed, structure.monthlyGross, month);
      if (tax > 0) deductions.push({ code: 'PT', label: 'Professional tax', amount: tax });
      const { lwf } = input.stateRules;
      if (lwf.enabled && lwf.months.includes(month)) {
        if (lwf.employee > 0) deductions.push({ code: 'LWF', label: 'Labour welfare fund', amount: lwf.employee });
        if (lwf.employer > 0) employer.push({ code: 'LWF_ER', label: 'Labour welfare fund (employer)', amount: lwf.employer });
      }
    }
  }
  let working: TaxWorking | undefined;
  if (settings.tds.enabled && structure.tds && payableDays > 0) {
    let monthly = Math.round(taxRaw);
    if (input.tax) {
      const amountOf = (code: string) => deductions.find((l) => l.code === code)?.amount ?? 0;
      const taxable = round2(earnings.filter((l) => l.taxable !== false).reduce((n, l) => n + l.amount, 0));
      const r = taxForMonth({ structure, settings, ctx: input.tax, now: { taxable, basic, hra, pf: amountOf('PF'), pt: amountOf('PT') } });
      monthly = r.amount;
      working = r.working;
    }
    if (monthly > 0) deductions.push({ code: 'TDS', label: 'Income tax (TDS)', amount: monthly });
  }
  for (const a of input.adjustments.filter((x) => !x.isEarning)) deductions.push({ code: 'ADJ', label: a.label, amount: round2(a.amount) });

  // Loan repayments come last, and never take more than is left or more than is owed.
  const loanRepayments: PayslipData['loanRepayments'] = [];
  let available = round2(gross - deductions.reduce((n, l) => n + l.amount, 0));
  for (const loan of input.loans) {
    const amount = round2(Math.max(0, Math.min(loan.emi, loan.outstanding, available)));
    if (amount <= 0) continue;
    deductions.push({ code: 'LOAN', label: `Repayment: ${loan.label}`, amount });
    loanRepayments.push({ loanId: loan.id, amount });
    available = round2(available - amount);
  }

  const totalDeductions = round2(deductions.reduce((n, l) => n + l.amount, 0));
  return {
    monthlyGross: structure.monthlyGross, calendarDays: input.calendarDays, payableDays, lopDays: round2(lopDays),
    earnings, deductions, employer, gross, totalDeductions,
    net: round2(gross - totalDeductions),
    employerCost: round2(gross + employer.reduce((n, l) => n + l.amount, 0)),
    loanRepayments,
    ...(working ? { tax: working } : {}),
  };
}
