const DAY_MS = 86_400_000;

const dateFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const shortFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const weekdayFmt = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });
const rel = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** Calendar dates arrive as UTC midnight; format them in UTC so they never shift a day. */
export const formatDate = (iso: string) => dateFmt.format(new Date(iso));
export const formatShortDate = (iso: string) => shortFmt.format(new Date(iso));
export const formatWeekday = (iso: string) => weekdayFmt.format(new Date(iso));

/** Whole days from today to a calendar date (negative = past). */
export function daysUntil(iso: string): number {
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((new Date(iso).getTime() - today) / DAY_MS);
}

/** "today", "tomorrow", "in 3 days", "2 days ago" */
export const relativeDay = (iso: string) => rel.format(daysUntil(iso), "day");

/** "5 minutes ago", "yesterday" — for timestamps. */
export function timeAgo(iso: string): string {
  const diff = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(diff);
  if (abs < 60_000) return "just now";
  if (abs < 3_600_000) return rel.format(Math.round(diff / 60_000), "minute");
  if (abs < DAY_MS) return rel.format(Math.round(diff / 3_600_000), "hour");
  if (abs < 30 * DAY_MS) return rel.format(Math.round(diff / DAY_MS), "day");
  return formatDate(iso);
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase();
}

export const titleCase = (value: string) =>
  value.toLowerCase().replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
