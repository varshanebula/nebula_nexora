import {
  ArrowLeftRight,
  CircleCheck,
  CircleDashed,
  OctagonX,
  TriangleAlert,
  UserMinus,
  UserPlus,
  type LucideIcon,
} from "lucide-react";

/** Display metadata for backend enums. One place, so wording and colour never drift between pages. */

export type ReadinessStatus = "READY" | "IN_PROGRESS" | "AT_RISK" | "BLOCKED";
export type TransitionType = "ONBOARDING" | "INTERNAL" | "OFFBOARDING";

export const READINESS: Record<ReadinessStatus, { label: string; icon: LucideIcon; text: string; bg: string; bar: string }> = {
  READY: { label: "Ready", icon: CircleCheck, text: "text-status-ready", bg: "bg-status-ready/12", bar: "bg-status-ready" },
  IN_PROGRESS: { label: "In progress", icon: CircleDashed, text: "text-status-progress", bg: "bg-status-progress/12", bar: "bg-status-progress" },
  AT_RISK: { label: "At risk", icon: TriangleAlert, text: "text-status-risk", bg: "bg-status-risk/12", bar: "bg-status-risk" },
  BLOCKED: { label: "Blocked", icon: OctagonX, text: "text-status-blocked", bg: "bg-status-blocked/12", bar: "bg-status-blocked" },
};
export const READINESS_ORDER: ReadinessStatus[] = ["BLOCKED", "AT_RISK", "IN_PROGRESS", "READY"];

export const TRANSITION: Record<TransitionType, { label: string; icon: LucideIcon; milestone: string; verb: (days: number) => string }> = {
  ONBOARDING: { label: "Onboarding", icon: UserPlus, milestone: "Joining", verb: (d) => when(d, "Joins", "Joined") },
  INTERNAL: { label: "Internal move", icon: ArrowLeftRight, milestone: "Effective", verb: (d) => when(d, "Effective", "Effective") },
  OFFBOARDING: { label: "Offboarding", icon: UserMinus, milestone: "Last day", verb: (d) => when(d, "Leaves", "Left") },
};

function when(days: number, future: string, past: string): string {
  if (days === 0) return `${future} today`;
  if (days === 1) return `${future} tomorrow`;
  if (days > 1) return `${future} in ${days} days`;
  return `${past} ${-days} day${days === -1 ? "" : "s"} ago`;
}

export const INTERNAL_KIND: Record<string, string> = {
  ROLE_CHANGE: "Role change",
  DEPARTMENT_CHANGE: "Department change",
  TEAM_TRANSFER: "Team transfer",
  LOCATION_CHANGE: "Location change",
  PROMOTION: "Promotion",
  MANAGER_CHANGE: "Manager change",
  WORK_ARRANGEMENT_CHANGE: "Work arrangement change",
};
