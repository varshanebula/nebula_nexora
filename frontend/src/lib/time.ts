"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarCheck, CalendarOff, CircleCheck, CircleDashed, CircleSlash, Clock, Hourglass, Moon, Palmtree, PartyPopper, TriangleAlert, type LucideIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { errorMessage } from "./api";

/** Types and helpers shared by the leave and attendance screens. */

export interface WorkPolicy {
  timezone: string;
  workdays: number[];
  minFullDayMinutes: number;
  minHalfDayMinutes: number;
}

export type RequestStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
export const REQUEST_STATUS: Record<RequestStatus, { label: string; className: string }> = {
  PENDING: { label: "Pending", className: "bg-status-risk/14 text-status-risk" },
  APPROVED: { label: "Approved", className: "bg-status-ready/14 text-status-ready" },
  REJECTED: { label: "Not approved", className: "bg-status-blocked/14 text-status-blocked" },
  CANCELLED: { label: "Cancelled", className: "bg-muted text-muted-foreground" },
};

export interface Person {
  id: string;
  name: string;
  jobTitle: string;
  department: string | null;
}

export interface Balance {
  leaveTypeId: string;
  name: string;
  code: string;
  isPaid: boolean;
  tracksBalance: boolean;
  allowHalfDay: boolean;
  granted: number;
  carried: number;
  adjusted: number;
  taken: number;
  balance: number;
  pending: number;
  available: number;
}

export interface LeaveRequest {
  id: string;
  startDate: string;
  endDate: string;
  startHalf: boolean;
  endHalf: boolean;
  days: number;
  reason: string | null;
  status: RequestStatus;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
  isDemo: boolean;
  type: { name: string; code: string; isPaid: boolean };
  employee: Person;
  can: { decide: boolean; cancel: boolean };
}

export interface Holiday {
  id?: string;
  date: string;
  name: string;
  location: string | null;
}

export type DayStatus = "PRESENT" | "HALF_DAY" | "ABSENT" | "ON_LEAVE" | "HALF_LEAVE" | "HOLIDAY" | "WEEKEND" | "IN_PROGRESS" | "MISSING_OUT" | "NOT_CLOCKED_IN" | "UPCOMING" | "NOT_EMPLOYED";

/** Every status has a label and an icon as well as a colour, so colour is never the only signal. */
export const DAY_STATUS: Record<DayStatus, { label: string; short: string; icon: LucideIcon; text: string; bg: string }> = {
  PRESENT: { label: "Present", short: "Present", icon: CircleCheck, text: "text-status-ready", bg: "bg-status-ready/12" },
  IN_PROGRESS: { label: "Clocked in", short: "In", icon: Clock, text: "text-status-progress", bg: "bg-status-progress/12" },
  HALF_DAY: { label: "Half day", short: "Half", icon: Hourglass, text: "text-status-risk", bg: "bg-status-risk/12" },
  ABSENT: { label: "Absent", short: "Absent", icon: CircleSlash, text: "text-status-blocked", bg: "bg-status-blocked/12" },
  MISSING_OUT: { label: "Clock-out missing", short: "No out", icon: TriangleAlert, text: "text-status-blocked", bg: "bg-status-blocked/12" },
  ON_LEAVE: { label: "On leave", short: "Leave", icon: Palmtree, text: "text-lavender", bg: "bg-lavender/12" },
  HALF_LEAVE: { label: "Half-day leave", short: "½ leave", icon: Palmtree, text: "text-lavender", bg: "bg-lavender/12" },
  HOLIDAY: { label: "Holiday", short: "Holiday", icon: PartyPopper, text: "text-muted-foreground", bg: "bg-muted" },
  WEEKEND: { label: "Day off", short: "Off", icon: Moon, text: "text-muted-foreground", bg: "bg-transparent" },
  NOT_CLOCKED_IN: { label: "Not clocked in", short: "Not in", icon: CircleDashed, text: "text-muted-foreground", bg: "bg-muted" },
  UPCOMING: { label: "Upcoming", short: "", icon: CalendarCheck, text: "text-muted-foreground", bg: "bg-transparent" },
  NOT_EMPLOYED: { label: "Not employed", short: "", icon: CalendarOff, text: "text-muted-foreground", bg: "bg-transparent" },
};

export interface AttendanceDay {
  date: string;
  status: DayStatus;
  firstIn: string | null;
  lastOut: string | null;
  workedMinutes: number;
  regularised: boolean;
  note: string | null;
}

export interface Correction {
  id: string;
  date: string;
  clockIn: string;
  clockOut: string;
  minutes: number;
  reason: string;
  status: RequestStatus;
  decidedBy: string | null;
  decisionNote: string | null;
  createdAt: string;
  employee: Person;
  can: { decide: boolean; cancel: boolean };
  recorded?: { clockIn: string | null; clockOut: string | null; minutes: number } | null;
}

export const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
export const hours = (minutes: number) => `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
export const isoDay = (iso: string) => iso.slice(0, 10);

/** A clock time in the organisation's zone, whatever zone the browser is in. */
export const clockTime = (iso: string | null, timezone: string) => (iso ? new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone }).format(new Date(iso)) : "—");

const rangeFmt = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
export function dateRange(r: { startDate: string; endDate: string; startHalf?: boolean; endHalf?: boolean }) {
  const a = rangeFmt.format(new Date(r.startDate));
  if (isoDay(r.startDate) === isoDay(r.endDate)) return `${a}${r.startHalf ? " (half day)" : ""}`;
  return `${a}${r.startHalf ? " (from midday)" : ""} – ${rangeFmt.format(new Date(r.endDate))}${r.endHalf ? " (until midday)" : ""}`;
}

const noop = () => () => {};
/** A query parameter a notification linked with, such as `?tab=`. Null on the server and during hydration, so markup always matches. */
export const useLinkedParam = (name: string) => useSyncExternalStore(noop, () => new URLSearchParams(window.location.search).get(name), () => null);
export const useLinkedTab = () => useLinkedParam("tab");

/** A change to leave or attendance. Success is announced only after the server confirms it. */
export function useTimeAction<TInput = void, TResult = unknown>(fn: (input: TInput) => Promise<TResult>, success?: string | ((result: TResult) => string)) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (result) => {
      for (const key of ["leave", "attendance", "notifications", "holidays", "work-policy", "timesheets", "projects", "utilisation"]) void qc.invalidateQueries({ queryKey: [key] });
      if (success) toast.success(typeof success === "function" ? success(result) : success);
    },
    onError: (err) => {
      // Field-level problems are shown beside the field by the form itself.
      if (!(err as { fields?: unknown }).fields) toast.error(errorMessage(err));
    },
  });
}
