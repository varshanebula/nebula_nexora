"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, errorMessage } from "./api";
import type { ReadinessStatus, TransitionType } from "./labels";
import type { Responsibility } from "./responsibilities";

export type CaseStatus = "DRAFT" | "PENDING_APPROVAL" | "ACTIVE" | "COMPLETED" | "CANCELLED";
export type TaskStatus = "PENDING" | "IN_PROGRESS" | "BLOCKED" | "COMPLETED" | "SKIPPED";
export type OwnerRole = "HR" | "IT" | "MANAGER" | "SECURITY" | "EMPLOYEE" | "SUCCESSOR" | "PAYROLL";
export type RequirementKind = "ACCESS" | "EQUIPMENT" | "TRAINING";

export const CASE_STATUS: Record<CaseStatus, { label: string; className: string }> = {
  DRAFT: { label: "Draft", className: "bg-muted text-muted-foreground" },
  PENDING_APPROVAL: { label: "Awaiting approval", className: "bg-status-risk/12 text-status-risk" },
  ACTIVE: { label: "Active", className: "bg-status-progress/12 text-status-progress" },
  COMPLETED: { label: "Completed", className: "bg-status-ready/12 text-status-ready" },
  CANCELLED: { label: "Cancelled", className: "bg-muted text-muted-foreground" },
};

export const OWNER_ROLE: Record<OwnerRole, string> = {
  HR: "People Operations",
  IT: "IT",
  MANAGER: "Manager",
  SECURITY: "Security",
  EMPLOYEE: "Employee",
  SUCCESSOR: "Successor",
  PAYROLL: "Payroll",
};
export const OWNER_ROLES = Object.keys(OWNER_ROLE) as OwnerRole[];
export const REQUIREMENT_KIND: Record<RequirementKind, string> = { EQUIPMENT: "Equipment", ACCESS: "Software and access", TRAINING: "Training" };

/** Page for a transition case. Onboarding has its own section; other types share the generic page. */
export const caseHref = (type: TransitionType, id: string) => `${CASE_SECTION[type].href}/${id}`;
export const CASE_SECTION: Record<TransitionType, { href: string; label: string }> = {
  ONBOARDING: { href: "/onboarding", label: "Onboarding" },
  INTERNAL: { href: "/transitions", label: "Internal moves" },
  OFFBOARDING: { href: "/offboarding", label: "Offboarding" },
};

export type TaskGate = "NONE" | "RESPONSIBILITY_PLAN" | "HANDOVER_VALIDATION" | "ACCESS_REVIEW" | "ACCESS_CHANGES" | "ASSET_RETURN" | "DETAILS_SUBMITTED" | "DETAILS_VERIFIED" | "KNOWLEDGE_CAPTURED" | "SETTLEMENT_APPROVED" | "SALARY_SET";
/** Conditions a task can be tied to: it cannot be completed until the records say so. Mirrors TaskGate on the server. */
export const GATE: Record<TaskGate, string> = {
  NONE: "No extra condition",
  RESPONSIBILITY_PLAN: "Every responsibility has a plan",
  HANDOVER_VALIDATION: "Every handover is validated",
  ACCESS_REVIEW: "Every access entry has a decision",
  ACCESS_CHANGES: "Every access change is confirmed",
  ASSET_RETURN: "Every asset is returned",
  DETAILS_SUBMITTED: "Every personal detail is submitted",
  DETAILS_VERIFIED: "Every personal detail is verified",
  KNOWLEDGE_CAPTURED: "Knowledge is captured and approved",
  SETTLEMENT_APPROVED: "The full-and-final settlement is approved",
  SALARY_SET: "Payroll has recorded the salary",
};

export interface AccessGrant {
  id: string;
  system: string;
  level: string | null;
  status: "ACTIVE" | "PENDING_GRANT" | "REVOKED" | "DENIED";
  decision: "GRANT" | "DENY" | "REVOKE" | "RETAIN" | null;
  decisionNote: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
  confirmedAt: string | null;
  confirmedBy: string | null;
  transitionCaseId: string | null;
  isDemo: boolean;
  canDecide: boolean;
  canConfirm: boolean;
}

export interface Asset {
  id: string;
  name: string;
  assetTag: string;
  category: string;
  status: "ASSIGNED" | "RETURNED" | "WRITTEN_OFF";
  returnNote: string | null;
  returnedAt: string | null;
  verifiedBy: string | null;
  isDemo: boolean;
  canReturn: boolean;
}

export interface DocumentRef {
  id: string;
  name: string;
  sizeBytes: number;
  createdAt: string;
  uploadedBy?: { name: string } | null;
  canDelete?: boolean;
}

export interface Issue {
  taskId: string;
  taskTitle: string;
  reason: string;
  severity: "critical" | "high" | "low";
  ownerRole: string;
  responsible: string | null;
  dependencyChain: string[];
}

export interface CaseTask {
  id: string;
  title: string;
  description: string | null;
  ownerRole: OwnerRole;
  assignee: { id: string; name: string } | null;
  dueDate: string;
  priority: string;
  status: TaskStatus;
  isCritical: boolean;
  requiresEvidence: boolean;
  requiresApproval: boolean;
  approvalStatus: "NOT_REQUIRED" | "PENDING" | "APPROVED" | "REJECTED";
  blockedReason: string | null;
  gate: { kind: TaskGate; label: string; ok: boolean; message: string } | null;
  completedAt: string | null;
  completedBy: string | null;
  dependsOn: { id: string; title: string; status: TaskStatus }[];
  waitingOn: string[];
  documents: DocumentRef[];
  canAct: boolean;
  canApprove: boolean;
  canEdit: boolean;
}

interface Person {
  id: string;
  fullName: string;
  jobTitle: string;
  avatarUrl: string | null;
  email: string;
}

export interface CaseDetail {
  id: string;
  type: TransitionType;
  status: CaseStatus;
  internalKind: string | null;
  departureType: string | null;
  targetDate: string;
  notes: string | null;
  isDemo: boolean;
  createdAt: string;
  approvedAt: string | null;
  completedAt: string | null;
  createdBy: string | null;
  approvedBy: string | null;
  templateName: string | null;
  employee: Person & { status: string; location: string; workMode: string; department: string | null; role: string | null; manager: Person | null; hasLogin: boolean };
  mentor: Person | null;
  firstDayPlan: { time: string; title: string }[];
  requirements: { kind: RequirementKind; name: string }[];
  readiness: {
    score: number;
    status: ReadinessStatus;
    daysToTarget: number;
    totalTasks: number;
    completedTasks: number;
    criticalTotal: number;
    criticalCompleted: number;
    overdueTasks: number;
    blockers: Issue[];
    risks: Issue[];
    incompleteRequirements: { taskId: string; taskTitle: string; ownerRole: string; responsible: string | null; dueDate: string }[];
  } | null;
  tasks: CaseTask[];
  documents: DocumentRef[];
  /** Internal moves: current state against the proposed one. */
  move: { field: string; from: string | null; to: string | null; changed: boolean }[] | null;
  responsibilities: Responsibility[];
  access: { grants: AccessGrant[]; otherActive: number; canAddGrant: boolean } | null;
  assets: { items: Asset[]; canAddAsset: boolean } | null;
  impact: {
    responsibilities: number;
    withoutPlan: number;
    notValidated: number;
    criticalOpen: number;
    needsDocumentation: number;
    accessUndecided: number;
    accessUnconfirmed: number;
    assetsOutstanding: number;
    departure: {
      projects: string[];
      pendingWork: { id: string; title: string; dueDate: string; isCritical: boolean; caseId: string; caseType: TransitionType; forEmployee: string }[];
      knowledge: { id: string; title: string; type: string; status: string; successor: string | null }[];
      customerRelationships: { id: string; title: string; successor: string | null }[];
      directReports: { id: string; fullName: string; jobTitle: string }[];
      inheriting: { id: string; name: string; from: string | null }[];
      notTracked: string[];
    } | null;
  } | null;
  activity: { id: string; summary: string; createdAt: string; note: string | null }[];
  permissions: { manage: boolean; edit: boolean; submit: boolean; activate: boolean; complete: boolean; cancel: boolean };
  completion: { ready: boolean; dateReached: boolean; openOptionalTasks: number } | null;
}

export interface CaseListItem {
  id: string;
  type: TransitionType;
  status: CaseStatus;
  internalKind: string | null;
  targetDate: string;
  isDemo: boolean;
  employee: { id: string; fullName: string; jobTitle: string; avatarUrl: string | null; department: string | null };
  totalTasks: number;
  completedTasks: number;
  readiness: { score: number; status: ReadinessStatus; blockers: number; risks: number; topIssue: string | null } | null;
}

export interface CaseList {
  items: CaseListItem[];
  total: number;
  page: number;
  pageSize: number;
  counts: Partial<Record<CaseStatus, number>>;
}

export interface Assignable {
  id: string;
  name: string;
  systemRole: string;
  jobTitle: string | null;
}

export const useCase = (id: string) => useQuery({ queryKey: ["cases", "detail", id], queryFn: () => api<CaseDetail>(`/transitions/${id}`) });

export const useAssignable = (enabled: boolean) =>
  useQuery({ queryKey: ["users", "assignable"], queryFn: () => api<Assignable[]>("/users/assignable"), enabled, staleTime: 5 * 60_000 });

/**
 * A mutation on a case or one of its tasks. On success it refreshes everything
 * derived from the case (detail, lists, dashboard, portal, notifications) and
 * only then shows the success message.
 */
export function useCaseAction<TVars = void>(fn: (vars: TVars) => Promise<unknown>, success?: string | ((vars: TVars) => string)) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async (_data, vars) => {
      await qc.invalidateQueries({ queryKey: ["cases"] });
      for (const key of ["dashboard", "portal", "notifications", "employees", "responsibilities", "knowledge"]) void qc.invalidateQueries({ queryKey: [key] });
      if (success) toast.success(typeof success === "string" ? success : success(vars));
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
}

export const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1_048_576 ? `${Math.round(n / 1024)} KB` : `${(n / 1_048_576).toFixed(1)} MB`);
