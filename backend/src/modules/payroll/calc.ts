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
};

export const structureInput = z.object({
  monthlyGross: z.number().min(1, 'Enter the monthly gross.').max(100_000_000).multipleOf(0.01),
  /** Overrides the organisation's split for this person. */
  basicPercent: rate.min(10).max(100).nullish().transform((v) => v ?? null),
  // Which statutory deductions apply to this person (for example, none for someone employed abroad).
  pf: z.boolean().default(true),
  esi: z.boolean().default(true),
  pt: z.boolean().default(true),
  tds: z.boolean().default(true),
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

/** A full month's fixed pay, split into components. */
export function monthlyComponents(structure: Pick<Structure, 'monthlyGross' | 'basicPercent'>, settings: PayrollSettings) {
  const basic = round2(pct(structure.monthlyGross, structure.basicPercent ?? settings.basicPercent));
  const hra = Math.min(round2(pct(basic, settings.hraPercentOfBasic)), round2(structure.monthlyGross - basic));
  return { basic, hra, special: round2(structure.monthlyGross - basic - hra) };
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

export interface PayInput {
  structure: Structure;
  settings: PayrollSettings;
  calendarDays: number;
  /** Calendar days in the month the person was employed. */
  employedDays: number;
  /** Unpaid days: unpaid leave, plus absences if the settings say so. */
  lopDays: number;
  adjustments: { label: string; amount: number; isEarning: boolean }[];
  loans: { id: string; label: string; emi: number; outstanding: number }[];
}

export function computePayslip(input: PayInput): PayslipData {
  const { structure, settings } = input;
  const payableDays = Math.max(0, Math.min(input.employedDays, input.calendarDays) - input.lopDays);
  const factor = input.calendarDays ? payableDays / input.calendarDays : 0;
  const full = monthlyComponents(structure, settings);

  const basic = round2(full.basic * factor);
  const hra = round2(full.hra * factor);
  const earnedFixed = round2(structure.monthlyGross * factor);
  const earnings: Line[] = [
    { code: 'BASIC', label: 'Basic pay', amount: basic },
    { code: 'HRA', label: 'House rent allowance', amount: hra },
    { code: 'SPECIAL', label: 'Special allowance', amount: round2(earnedFixed - basic - hra) }, // takes the rounding remainder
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
  if (settings.pt.enabled && structure.pt && earnedFixed > 0) {
    const slab = settings.pt.slabs.find((s) => s.upTo === null || earnedFixed <= s.upTo) ?? settings.pt.slabs.at(-1)!;
    if (slab.amount > 0) deductions.push({ code: 'PT', label: 'Professional tax', amount: slab.amount });
  }
  if (settings.tds.enabled && structure.tds && payableDays > 0) {
    // A twelfth of the year's projected tax, in proportion to the days actually paid this month.
    const monthly = Math.round((annualTax(structure.monthlyGross * 12, settings.tds) / 12) * factor);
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
    monthlyGross: structure.monthlyGross, calendarDays: input.calendarDays, payableDays, lopDays: input.lopDays,
    earnings, deductions, employer, gross, totalDeductions,
    net: round2(gross - totalDeductions),
    employerCost: round2(gross + employer.reduce((n, l) => n + l.amount, 0)),
    loanRepayments,
  };
}
