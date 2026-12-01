import type { Person, WorkPolicy } from "./time";

/** Types and helpers for projects, timesheets and utilisation. */

export type TimesheetStatus = "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED";
export const TIMESHEET_STATUS: Record<TimesheetStatus, { label: string; className: string }> = {
  DRAFT: { label: "Not submitted", className: "bg-muted text-muted-foreground" },
  SUBMITTED: { label: "Waiting for approval", className: "bg-status-risk/14 text-status-risk" },
  APPROVED: { label: "Approved", className: "bg-status-ready/14 text-status-ready" },
  REJECTED: { label: "Sent back", className: "bg-status-blocked/14 text-status-blocked" },
};

export type ProjectStatus = "ACTIVE" | "ON_HOLD" | "CLOSED";
export const PROJECT_STATUS: Record<ProjectStatus, { label: string; className: string }> = {
  ACTIVE: { label: "Active", className: "bg-status-ready/14 text-status-ready" },
  ON_HOLD: { label: "On hold", className: "bg-status-risk/14 text-status-risk" },
  CLOSED: { label: "Closed", className: "bg-muted text-muted-foreground" },
};

export interface WeekDay {
  date: string;
  expectedMinutes: number;
  leave: number;
  holiday: string | null;
  attendanceMinutes: number;
  loggable: boolean;
}
export interface WeekProject {
  id: string;
  code: string;
  name: string;
  client: string | null;
  billable: boolean;
  openToAll: boolean;
  /** ISO dates in this week on which time can be logged here. */
  dates: string[];
}
export interface WeekEntry {
  projectId: string;
  date: string;
  minutes: number;
  note: string | null;
  billable: boolean;
}
export interface Week {
  id: string | null;
  employee: Person;
  weekStart: string;
  weekEnd: string;
  today: string;
  status: TimesheetStatus;
  policy: WorkPolicy;
  days: WeekDay[];
  projects: WeekProject[];
  entries: WeekEntry[];
  totalMinutes: number;
  billableMinutes: number;
  expectedMinutes: number;
  submittedAt: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  can: { edit: boolean; submit: boolean; recall: boolean; decide: boolean; reopen: boolean };
}

export interface ProjectListItem {
  id: string;
  code: string;
  name: string;
  client: string | null;
  billable: boolean;
  openToAll: boolean;
  status: ProjectStatus;
  startDate: string;
  endDate: string | null;
  isDemo: boolean;
  manager: { id: string; name: string } | null;
  people: number;
  fte: number;
  loggedMinutes: number;
  canEdit: boolean;
}
export interface Allocation {
  id: string;
  percent: number;
  role: string | null;
  startDate: string;
  endDate: string | null;
  current: boolean;
  employee: Person;
  totalPercent: number | null;
  leavingOn: string | null;
  loggedMinutes: number;
}
export interface ProjectDetail extends Omit<ProjectListItem, "people" | "fte"> {
  description: string | null;
  allocations: Allocation[];
}

/** "7.5" → 450. Rounds to the nearest quarter hour. Null when it is not a sensible number of hours. */
export function parseHours(text: string): number | null {
  const t = text.trim().replace(",", ".");
  if (t === "") return 0;
  const clock = /^(\d{1,2}):([0-5]\d)$/.exec(t);
  const value = clock ? Number(clock[1]) + Number(clock[2]) / 60 : /^\d{1,2}(\.\d{1,2})?$/.test(t) ? Number(t) : NaN;
  if (Number.isNaN(value) || value > 16) return null;
  return Math.round((value * 60) / 15) * 15;
}

/** 450 → "7.5" */
export const hoursText = (minutes: number) => (minutes ? String(Math.round((minutes / 60) * 100) / 100) : "");
/** 450 → "7.5h" */
export const h = (minutes: number) => `${Math.round((minutes / 60) * 10) / 10}h`;

const dayFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
export const weekLabel = (weekStart: string, weekEnd?: string) => `${dayFmt.format(new Date(weekStart))} – ${dayFmt.format(new Date(weekEnd ?? new Date(weekStart).getTime() + 6 * 86_400_000))}`;
