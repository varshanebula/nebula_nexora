"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { errorMessage } from "./api";
import type { Person } from "./time";

/** Types and helpers shared by expenses, the helpdesk and performance. */

export type Tone = "muted" | "ready" | "risk" | "blocked" | "progress";
export const TONE: Record<Tone, string> = {
  muted: "bg-muted text-muted-foreground",
  ready: "bg-status-ready/14 text-status-ready",
  risk: "bg-status-risk/14 text-status-risk",
  blocked: "bg-status-blocked/14 text-status-blocked",
  progress: "bg-status-progress/14 text-status-progress",
};

/** A change in one of these modules. Success is announced only after the server confirms it. */
export function useWorkAction<TInput = void, TResult = unknown>(keys: string[], fn: (input: TInput) => Promise<TResult>, success?: string | ((result: TResult) => string)) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (result) => {
      for (const key of [...keys, "notifications"]) void qc.invalidateQueries({ queryKey: [key] });
      if (success) toast.success(typeof success === "function" ? success(result) : success);
    },
    onError: (err) => {
      if (!(err as { fields?: unknown }).fields) toast.error(errorMessage(err));
    },
  });
}

// ── Expenses ──

export type ExpenseStatus = "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED";
export interface ExpensePolicy {
  receiptRequiredAbove: number;
  categories: { name: string; limit: number | null }[];
}
export interface Expense {
  id: string;
  title: string;
  category: string;
  expenseDate: string;
  amount: number;
  description: string | null;
  justification: string | null;
  status: ExpenseStatus;
  flags: string[];
  hasReceipt: boolean;
  receiptName: string | null;
  submittedAt: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
  project: { id: string; name: string; code: string } | null;
  employee: Person;
  payment: { month: string | null; state: "SCHEDULED" | "PAID" | "CANCELLED" } | null;
  can: { edit: boolean; submit: boolean; withdraw: boolean; remove: boolean; decide: boolean };
}
export function expenseState(e: Expense): { label: string; tone: Tone } {
  if (e.status === "DRAFT") return { label: "Draft", tone: "muted" };
  if (e.status === "SUBMITTED") return { label: "Waiting for approval", tone: "risk" };
  if (e.status === "REJECTED") return { label: "Not approved", tone: "blocked" };
  if (e.payment?.state === "PAID") return { label: "Repaid", tone: "ready" };
  if (e.payment?.state === "CANCELLED") return { label: "Approved, payment held", tone: "blocked" };
  return { label: "Approved", tone: "progress" };
}
export const EXPENSE_FLAG: Record<string, string> = { OVER_LIMIT: "Over the policy limit", POSSIBLE_DUPLICATE: "Same amount on the same day as another claim" };

// ── Helpdesk ──

export type TicketStatus = "OPEN" | "IN_PROGRESS" | "WAITING" | "RESOLVED" | "CLOSED";
export const TICKET_STATUS: Record<TicketStatus, { label: string; forRequester: string; tone: Tone }> = {
  OPEN: { label: "New", forRequester: "Received", tone: "risk" },
  IN_PROGRESS: { label: "In progress", forRequester: "Being looked at", tone: "progress" },
  WAITING: { label: "Waiting for the requester", forRequester: "Waiting for your reply", tone: "risk" },
  RESOLVED: { label: "Resolved", forRequester: "Resolved: is it fixed?", tone: "ready" },
  CLOSED: { label: "Closed", forRequester: "Closed", tone: "muted" },
};
export interface TicketSummary {
  id: string;
  number: number;
  subject: string;
  category: string;
  categoryLabel: string;
  status: TicketStatus;
  priority: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  createdAt: string;
  updatedAt: string;
  awaitingFirstResponse: boolean;
  requester: { id: string; name: string; jobTitle: string | null; department: string | null };
  assignee: { id: string; name: string } | null;
  isMine: boolean;
  messages: number;
}
export interface Ticket extends Omit<TicketSummary, "messages"> {
  messages: { id: string; body: string; internal: boolean; createdAt: string; author: string; fromRequester: boolean }[];
  team: { id: string; name: string }[];
  categories: { key: string; label: string }[];
  can: { reply: boolean; handle: boolean; close: boolean; reopen: boolean };
}

// ── Performance ──

export type GoalStatus = "ACTIVE" | "DONE" | "DROPPED";
export interface Goal {
  id: string;
  title: string;
  description: string | null;
  dueDate: string | null;
  progress: number;
  status: GoalStatus;
  employee: { id: string; name: string };
  updates: { id: string; progress: number; note: string | null; createdAt: string; by: string | null }[];
}
export type ReviewStatus = "SELF_PENDING" | "MANAGER_PENDING" | "SHARED" | "ACKNOWLEDGED";
export const REVIEW_STATUS: Record<ReviewStatus, { label: string; tone: Tone }> = {
  SELF_PENDING: { label: "Self-assessment due", tone: "risk" },
  MANAGER_PENDING: { label: "Manager review due", tone: "progress" },
  SHARED: { label: "Shared, not yet acknowledged", tone: "progress" },
  ACKNOWLEDGED: { label: "Complete", tone: "ready" },
};
export const RATINGS = ["Below expectations", "Partly meets expectations", "Meets expectations", "Exceeds expectations", "Outstanding"];
export interface SelfReview { achievements: string; challenges: string; nextGoals: string; rating: number | null }
export interface ManagerReview { strengths: string; improvements: string; summary: string; rating: number | null }
export interface Review {
  id: string;
  status: ReviewStatus;
  role: "subject" | "reviewer" | "hr";
  cycle: { id: string; name: string; periodStart: string; periodEnd: string; selfDueDate: string; managerDueDate: string; status: "DRAFT" | "ACTIVE" | "CLOSED" };
  employee: Person;
  reviewer: { id: string; name: string } | null;
  goals: { id: string; title: string; progress: number; status: GoalStatus }[];
  self: SelfReview | null;
  selfSubmittedAt: string | null;
  manager: ManagerReview | null;
  sharedAt: string | null;
  response: string | null;
  acknowledgedAt: string | null;
  can: { editSelf: boolean; editManager: boolean; acknowledge: boolean; skipSelf: boolean; reassign: boolean };
}
