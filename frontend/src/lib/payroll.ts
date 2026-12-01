"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { errorMessage } from "./api";
import type { Person } from "./time";

/** Types and helpers for payroll, state rules, tax and "My pay". */

export type RunStatus = "DRAFT" | "SUBMITTED" | "APPROVED" | "PAID";
export const RUN_STATUS: Record<RunStatus, { label: string; className: string }> = {
  DRAFT: { label: "Draft", className: "bg-muted text-muted-foreground" },
  SUBMITTED: { label: "Waiting for approval", className: "bg-status-risk/14 text-status-risk" },
  APPROVED: { label: "Approved, not yet paid", className: "bg-status-progress/14 text-status-progress" },
  PAID: { label: "Paid", className: "bg-status-ready/14 text-status-ready" },
};

/** What each review flag means, in words. */
export const FLAG: Record<string, { label: string; serious?: boolean }> = {
  NO_BANK_DETAILS: { label: "No verified bank details", serious: true },
  NEGATIVE_NET: { label: "Deductions exceed pay", serious: true },
  ZERO_PAY: { label: "Nothing to pay" },
  HIGH_LOP: { label: "More than 5 unpaid days" },
  NET_CHANGE: { label: "Pay changed by over 20%" },
  MISSING_CLOCK_OUT: { label: "Attendance has a missing clock-out" },
  PART_MONTH: { label: "Joined or left mid-month" },
  SALARY_CHANGED: { label: "Salary changed during the month" },
  PROOFS_PENDING: { label: "Tax proofs not yet verified, so their declared deductions no longer count" },
  NO_STATE_RULES: { label: "No state rules apply, so no professional tax was deducted", serious: true },
};

export interface Line {
  code: string;
  label: string;
  amount: number;
}
export interface TaxWorking {
  regime: "NEW" | "OLD";
  income: number;
  reductions: { label: string; amount: number }[];
  taxableIncome: number;
  taxForYear: number;
  alreadyDeducted: number;
  monthsLeft: number;
  assumedMonths: number;
}
export interface Breakdown {
  monthlyGross: number;
  components: { basic: number; hra: number; allowances: { label: string; amount: number }[]; special: number };
  ctc: { employerPf: number; employerEsi: number; gratuity: number; monthlyCtc: number; annual: number };
  deductions: Line[];
  employer: Line[];
  net: number;
  employerCost: number;
}
export interface RunListItem {
  id: string;
  month: string;
  status: RunStatus;
  headcount: number;
  totalNet: number;
  totalGross: number;
  employerCost: number;
  preparedBy: string | null;
  approvedBy: string | null;
  isDemo: boolean;
}
export interface RunPayslip {
  id: string;
  employee: Person;
  payableDays: number;
  lopDays: number;
  gross: number;
  deductions: number;
  net: number;
  flags: string[];
}
export interface Run {
  id: string;
  month: string;
  status: RunStatus;
  headcount: number;
  totals: { gross: number; deductions: number; net: number; employerCost: number };
  skipped: { employeeId: string; name: string; reason: string }[];
  unconfirmedStates: { code: string; name: string }[];
  preparedBy: string | null;
  computedAt: string;
  submittedAt: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  decisionNote: string | null;
  paidBy: string | null;
  paidAt: string | null;
  paymentReference: string | null;
  payslips: RunPayslip[];
  can: { recalculate: boolean; submit: boolean; discard: boolean; decide: boolean; preparedByYou: boolean; withdraw: boolean; markPaid: boolean };
}
export interface Payslip {
  id: string;
  month: string;
  released: boolean;
  runStatus: RunStatus;
  paidAt: string | null;
  organization: string;
  employee: { id: string; name: string; code: string; jobTitle: string; department: string | null; location: string; joiningDate: string };
  monthlyGross: number;
  calendarDays: number;
  payableDays: number;
  lopDays: number;
  earnings: Line[];
  deductions: Line[];
  employer: Line[];
  gross: number;
  totalDeductions: number;
  net: number;
  employerCost: number;
  tax?: TaxWorking;
}
export interface LoanView {
  id: string;
  label: string;
  startMonth: string;
  status: "OPEN" | "APPLIED" | "CANCELLED";
  principal: number;
  emi: number;
  outstanding: number;
  repaid: number;
  note: string | null;
}

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2, minimumFractionDigits: 0 });
const inrExact = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2 });
/** ₹1,20,000 */
export const money = (n: number) => inr.format(n);
/** ₹1,20,000.00, for payslip lines. */
export const moneyExact = (n: number) => inrExact.format(n);
export const monthName = (month: string) => new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));

/** A payroll change. Success is announced only after the server confirms it. */
export function usePayrollAction<TInput = void, TResult = unknown>(fn: (input: TInput) => Promise<TResult>, success?: string | ((result: TResult) => string)) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (result) => {
      void qc.invalidateQueries({ queryKey: ["payroll"] });
      void qc.invalidateQueries({ queryKey: ["notifications"] });
      if (success) toast.success(typeof success === "function" ? success(result) : success);
    },
    onError: (err) => {
      if (!(err as { fields?: unknown }).fields) toast.error(errorMessage(err));
    },
  });
}
