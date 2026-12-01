"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import type { TransitionType } from "./labels";

export type KnowledgeStatus = "CAPTURED" | "STRUCTURED" | "OWNER_APPROVED" | "SUCCESSOR_VALIDATED" | "VERIFIED";

export const KNOWLEDGE_TYPE: Record<string, string> = {
  PROJECT: "Project knowledge",
  OPERATIONAL_PROCEDURE: "Operational procedure",
  DEPLOYMENT_PROCEDURE: "Deployment procedure",
  INCIDENT_RESOLUTION: "Incident resolution",
  BUSINESS_PROCESS: "Business process",
  CUSTOMER: "Customer knowledge",
  TECHNICAL_ARCHITECTURE: "Technical architecture",
  RECURRING_RESPONSIBILITY: "Recurring responsibility",
  TROUBLESHOOTING: "Troubleshooting",
};

export const KNOWLEDGE_STATUS: Record<KnowledgeStatus, { label: string; className: string }> = {
  CAPTURED: { label: "Captured", className: "bg-muted text-muted-foreground" },
  STRUCTURED: { label: "Owner reviewing", className: "bg-status-progress/12 text-status-progress" },
  OWNER_APPROVED: { label: "Awaiting successor", className: "bg-status-risk/12 text-status-risk" },
  SUCCESSOR_VALIDATED: { label: "Awaiting manager", className: "bg-status-risk/12 text-status-risk" },
  VERIFIED: { label: "Verified", className: "bg-status-ready/12 text-status-ready" },
};

/** Sections of the structured document, in reading order. */
export const SECTIONS: { key: string; label: string; list?: boolean }[] = [
  { key: "summary", label: "Summary" },
  { key: "purpose", label: "Purpose" },
  { key: "scope", label: "Scope" },
  { key: "dependencies", label: "Dependencies", list: true },
  { key: "procedure", label: "Procedure", list: true },
  { key: "commonIssues", label: "Common issues", list: true },
  { key: "troubleshooting", label: "Troubleshooting" },
  { key: "recovery", label: "Recovery" },
  { key: "relatedSystems", label: "Related systems", list: true },
  { key: "gaps", label: "Not documented elsewhere" },
  { key: "successorNotes", label: "What the successor should know" },
];

interface PersonRef {
  id: string;
  fullName: string;
  jobTitle: string;
  avatarUrl: string | null;
}

export interface KnowledgeItem {
  id: string;
  title: string;
  type: string;
  status: KnowledgeStatus;
  isDemo: boolean;
  updatedAt: string;
  createdAt: string;
  owner: PersonRef;
  successor: (PersonRef & { hasLogin: boolean }) | null;
  responsibility: { id: string; name: string } | null;
  transition: { id: string; type: TransitionType } | null;
  reviewNote: string | null;
  verifiedBy: string | null;
  ownerApprovedAt: string | null;
  successorValidatedAt: string | null;
  verifiedAt: string | null;
  steps: { key: string; label: string; by: string | null; done: boolean }[];
  waitingOn: string | null;
  can: { editAnswers: boolean; structure: boolean; editContent: boolean; approve: boolean; setSuccessor: boolean; validate: boolean; sendBack: boolean; confirm: boolean; delete: boolean };
}

export interface KnowledgeDetail extends KnowledgeItem {
  answers: Record<string, string | undefined>;
  content: Record<string, string | string[] | boolean | undefined>;
  questions: { key: string; label: string; required: boolean }[];
}

export interface CaptureOptions {
  questions: { key: string; label: string; required: boolean }[];
  types: string[];
  responsibilities: { id: string; name: string; needsDocumentation: boolean; knowledgeItems: number }[];
  people: { id: string; fullName: string; jobTitle: string }[];
}

export const useKnowledge = (id: string) => useQuery({ queryKey: ["knowledge", "detail", id], queryFn: () => api<KnowledgeDetail>(`/knowledge/${id}`) });
export const useCaptureOptions = () => useQuery({ queryKey: ["knowledge", "options"], queryFn: () => api<CaptureOptions>("/knowledge/options") });

/** Hints that help people answer usefully. Keyed by question. */
export const QUESTION_HINT: Record<string, string> = {
  whatItDoes: "Describe it to someone who has never seen it.",
  howItWorks: "One step per line works best — it becomes the procedure.",
  systems: "Separate with commas.",
  dependencies: "One per line: people, systems, access, schedules.",
  commonFailures: "One per line.",
  undocumented: "Anything that lives only in your head or your notes.",
  whoTakesOver: "If you know. The successor is chosen above.",
};
