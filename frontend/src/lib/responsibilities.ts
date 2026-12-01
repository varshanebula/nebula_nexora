"use client";

import type { TransitionType } from "./labels";

export type TransferPlan = "UNDECIDED" | "TRANSFER" | "SPLIT" | "TEAM" | "UNASSIGNED";
export type Priority = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

interface PersonRef {
  id: string;
  fullName: string;
  jobTitle: string;
  avatarUrl: string | null;
}

export interface Responsibility {
  id: string;
  name: string;
  description: string | null;
  priority: Priority;
  frequency: string;
  associatedProjects: string[];
  associatedSystems: string[];
  documentationUrl: string | null;
  needsDocumentation: boolean;
  knowledgeItems: number;
  isDemo: boolean;
  owner: PersonRef | null;
  department: { id: string; name: string } | null;
  teamDepartment: { id: string; name: string } | null;
  transferPlan: TransferPlan;
  successors: PersonRef[];
  handoverStatus: "NOT_STARTED" | "IN_PROGRESS" | "HANDED_OVER";
  validationStatus: "NOT_VALIDATED" | "PENDING" | "VALIDATED";
  handedOverAt: string | null;
  validatedAt: string | null;
  validatedBy: string | null;
  transition: { id: string; type: TransitionType; targetDate: string; employeeName: string } | null;
  can: { edit: boolean; plan: boolean; handOver: boolean; validate: boolean; validatesAsSuccessor: boolean };
}

export interface Suggestions {
  suggestions: (PersonRef & { reasons: string[]; load: number; plannedPercent: number })[];
  basis: string;
  missing: string | null;
}

export const PRIORITY: Record<Priority, { label: string; className: string }> = {
  CRITICAL: { label: "Critical", className: "bg-status-blocked/12 text-status-blocked" },
  HIGH: { label: "High", className: "bg-status-risk/12 text-status-risk" },
  MEDIUM: { label: "Medium", className: "bg-muted text-muted-foreground" },
  LOW: { label: "Low", className: "bg-muted text-muted-foreground" },
};
export const FREQUENCY: Record<string, string> = { DAILY: "Daily", WEEKLY: "Weekly", MONTHLY: "Monthly", QUARTERLY: "Quarterly", AD_HOC: "As needed" };

export const PLAN: Record<TransferPlan, { label: string; hint: string }> = {
  UNDECIDED: { label: "Not decided", hint: "No plan yet" },
  TRANSFER: { label: "Transfer to one person", hint: "One person takes it over completely" },
  SPLIT: { label: "Split between people", hint: "Two or more people share it" },
  TEAM: { label: "Assign to a team", hint: "A department owns it collectively" },
  UNASSIGNED: { label: "Leave unassigned for now", hint: "Nobody takes it on yet — recorded as an accepted gap" },
};

/** Where a responsibility will land, in a few words. */
export function destination(r: Responsibility): string {
  if (r.transferPlan === "TEAM") return r.teamDepartment ? `${r.teamDepartment.name} team` : "A team";
  if (r.transferPlan === "UNASSIGNED") return "Unassigned";
  if (r.successors.length) return r.successors.map((s) => s.fullName).join(" and ");
  return "No successor";
}
