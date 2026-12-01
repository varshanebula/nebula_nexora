// Date-only helpers. Calendar dates are stored as UTC midnight (@db.Date).

const DAY_MS = 86_400_000;

export function startOfDay(d: Date = new Date()): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export function addDays(d: Date, days: number): Date {
  return new Date(startOfDay(d).getTime() + days * DAY_MS);
}

/** Whole days from `from` to `to` (negative if `to` is in the past). */
export function daysBetween(from: Date, to: Date): number {
  return Math.round((startOfDay(to).getTime() - startOfDay(from).getTime()) / DAY_MS);
}
