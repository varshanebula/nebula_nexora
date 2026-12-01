import { z } from 'zod';
import { monthlyComponents, round2, type Line, type PayrollSettings, type PayslipData, type Structure } from './calc.js';

/**
 * Full-and-final settlement: what someone is owed, and owes, when they leave.
 * Pure, like the payslip calculation. The same caution applies: leave
 * encashment and gratuity follow configurable rules and are estimates, and the
 * tax treatment of those payments is not modelled.
 */

const item = z.object({ label: z.string().trim().min(2, 'Say what this is.').max(60), amount: z.number().min(0.01, 'Enter an amount.').max(100_000_000).multipleOf(0.01) });
export const settlementInputs = z.object({
  /** Days of notice not served, recovered at a day's gross pay each. */
  noticeShortfallDays: z.number().min(0).max(180).multipleOf(0.5, 'Use whole or half days.').default(0),
  otherEarnings: z.array(item).max(10).default([]),
  /** For example, the value of an asset that was not returned. */
  otherDeductions: z.array(item).max(10).default([]),
  note: z.string().trim().max(300).nullish().transform((v) => v || null),
});
export type SettlementInputs = z.infer<typeof settlementInputs>;

export interface SettlementData {
  inputs: SettlementInputs;
  /** The final month's pay, by the same rules as a normal payslip. Null when a payroll run already paid it. */
  salary: { month: string; payableDays: number; lopDays: number; calendarDays: number } | null;
  encashed: { leaveTypeId: string; name: string; days: number }[];
  /** Completed years counted for gratuity, or null when it does not apply. */
  gratuityYears: number | null;
  earnings: Line[];
  deductions: Line[];
  gross: number;
  totalDeductions: number;
  /** Negative means the employee owes the company. */
  net: number;
  loanRepayments: { loanId: string; amount: number }[];
  /** Assets still recorded against the person, by name. */
  assetsHeld: string[];
}

/**
 * Service counted for gratuity: completed years, with a final part-year of six
 * months or more counted as a year. Null below the qualifying period.
 */
export function gratuityYears(joiningDate: Date, lastWorkingDay: Date, minYears: number): number | null {
  let months = (lastWorkingDay.getUTCFullYear() - joiningDate.getUTCFullYear()) * 12 + lastWorkingDay.getUTCMonth() - joiningDate.getUTCMonth();
  if (lastWorkingDay.getUTCDate() < joiningDate.getUTCDate()) months--;
  const completed = Math.floor(months / 12);
  if (completed < minYears) return null;
  return completed + (months % 12 >= 6 ? 1 : 0);
}

export interface SettlementFacts {
  structure: Structure;
  settings: PayrollSettings;
  inputs: SettlementInputs;
  salaryMonth: string | null;
  /** Calculated without loan repayments: loans are settled in full below. */
  salary: PayslipData | null;
  leave: { leaveTypeId: string; name: string; days: number }[];
  joiningDate: Date;
  lastWorkingDay: Date;
  loans: { id: string; label: string; outstanding: number }[];
  assetsHeld: string[];
}

export function computeSettlement(f: SettlementFacts): SettlementData {
  const { structure, settings, inputs } = f;
  const full = monthlyComponents(structure, settings);
  const earnings: Line[] = [];
  const deductions: Line[] = [];

  if (f.salary) {
    earnings.push(...f.salary.earnings);
    deductions.push(...f.salary.deductions.filter((d) => d.code !== 'LOAN'));
  }

  const perLeaveDay = (settings.encashment.basis === 'BASIC' ? full.basic : structure.monthlyGross) / settings.encashment.divisor;
  const encashed = f.leave.filter((l) => l.days > 0);
  for (const l of encashed) earnings.push({ code: 'ENCASH', label: `Leave encashment: ${l.days} day${l.days === 1 ? '' : 's'} of ${l.name.toLowerCase()}`, amount: round2(l.days * perLeaveDay) });

  const years = settings.gratuity.enabled ? gratuityYears(f.joiningDate, f.lastWorkingDay, settings.gratuity.minYears) : null;
  // Fifteen days' basic pay for each year, on a 26-day month.
  if (years) earnings.push({ code: 'GRATUITY', label: `Gratuity: ${years} years of service`, amount: Math.round((15 / 26) * full.basic * years) });

  for (const e of inputs.otherEarnings) earnings.push({ code: 'OTHER', label: e.label, amount: round2(e.amount) });

  if (inputs.noticeShortfallDays > 0) deductions.push({ code: 'NOTICE', label: `Notice not served: ${inputs.noticeShortfallDays} day${inputs.noticeShortfallDays === 1 ? '' : 's'}`, amount: round2((structure.monthlyGross / 30) * inputs.noticeShortfallDays) });
  // Whatever is still owed on loans is recovered in full. It can take the settlement below zero.
  const loanRepayments = f.loans.filter((l) => l.outstanding > 0).map((l) => ({ loanId: l.id, amount: round2(l.outstanding) }));
  for (const l of f.loans.filter((x) => x.outstanding > 0)) deductions.push({ code: 'LOAN', label: `Loan balance: ${l.label}`, amount: round2(l.outstanding) });
  for (const d of inputs.otherDeductions) deductions.push({ code: 'OTHER', label: d.label, amount: round2(d.amount) });

  const gross = round2(earnings.reduce((n, l) => n + l.amount, 0));
  const totalDeductions = round2(deductions.reduce((n, l) => n + l.amount, 0));
  return {
    inputs,
    salary: f.salary && f.salaryMonth ? { month: f.salaryMonth, payableDays: f.salary.payableDays, lopDays: f.salary.lopDays, calendarDays: f.salary.calendarDays } : null,
    encashed, gratuityYears: years, earnings, deductions, gross, totalDeductions,
    net: round2(gross - totalDeductions),
    loanRepayments, assetsHeld: f.assetsHeld,
  };
}
