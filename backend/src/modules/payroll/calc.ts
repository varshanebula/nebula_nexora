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
export function annualTax(annualGross: number, tds: PayrollSettings['tds']): number {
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
  adjustments: { label: string; amount: number; isEarning: boolean }[];
  loans: { id: string; label: string; emi: number; outstanding: number }[];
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
    ...input.adjustments.filter((a) => a.isEarning).map((a) => ({ code: 'ADJ', label: a.label, amount: round2(a.amount) })),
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
  if (settings.tds.enabled && structure.tds && payableDays > 0) {
    const monthly = Math.round(taxRaw);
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
  };
}
