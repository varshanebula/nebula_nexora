/**
 * Pure rules for leave and attendance: no database, no clock. Everything that
 * decides a number of days or a day's status lives here and is unit-tested.
 */
export interface WorkPolicy {
  /** IANA zone the organisation keeps time in. */
  timezone: string;
  /** Working weekdays, 0 = Sunday … 6 = Saturday. */
  workdays: number[];
  minFullDayMinutes: number;
  minHalfDayMinutes: number;
}

export const DEFAULT_POLICY: WorkPolicy = { timezone: 'Asia/Kolkata', workdays: [1, 2, 3, 4, 5], minFullDayMinutes: 480, minHalfDayMinutes: 240 };

const DAY = 86_400_000;
export const isoDate = (d: Date) => d.toISOString().slice(0, 10);
export const parseDate = (s: string) => new Date(`${s}T00:00:00Z`);
export const round2 = (n: number) => Math.round(n * 100) / 100;
const roundHalf = (n: number) => Math.round(n * 2) / 2;

export function* eachDay(from: Date, to: Date): Generator<Date> {
  for (let t = from.getTime(); t <= to.getTime(); t += DAY) yield new Date(t);
}

export const isWorkingDay = (date: Date, policy: WorkPolicy, holidays: ReadonlySet<string>) => policy.workdays.includes(date.getUTCDay()) && !holidays.has(isoDate(date));

export interface LeaveSpan {
  startDate: Date;
  endDate: Date;
  startHalf: boolean;
  endHalf: boolean;
}

/** Working days a leave request uses. Weekends and holidays inside the range cost nothing. */
export function countLeaveDays(span: LeaveSpan, policy: WorkPolicy, holidays: ReadonlySet<string>): number {
  let days = 0;
  for (const d of eachDay(span.startDate, span.endDate)) if (isWorkingDay(d, policy, holidays)) days++;
  const single = span.startDate.getTime() === span.endDate.getTime();
  if (span.startHalf && isWorkingDay(span.startDate, policy, holidays)) days -= 0.5;
  // On a one-day request the two flags mean the same half day; never subtract twice.
  if (span.endHalf && !(single && span.startHalf) && isWorkingDay(span.endDate, policy, holidays)) days -= 0.5;
  return Math.max(0, days);
}

/** How much of `date` the request covers: 1, 0.5 or 0. */
export function leaveFraction(span: LeaveSpan, date: Date): number {
  const t = date.getTime();
  if (t < span.startDate.getTime() || t > span.endDate.getTime()) return 0;
  if ((span.startHalf && t === span.startDate.getTime()) || (span.endHalf && t === span.endDate.getTime())) return 0.5;
  return 1;
}

export interface GrantRule {
  annualDays: number;
  accrual: 'UPFRONT' | 'MONTHLY';
}

/**
 * The grants an employee is due for `year` as of `asOf`. Each has a stable key,
 * so issuing them twice is harmless.
 *   UPFRONT: one grant, pro-rated by the months left when they joined.
 *   MONTHLY: one twelfth at the start of each month worked so far.
 */
export function grantsFor(rule: GrantRule, year: number, joiningDate: Date, asOf: Date): { key: string; days: number }[] {
  if (joiningDate.getTime() > asOf.getTime()) return [];
  const joinYear = joiningDate.getUTCFullYear();
  if (joinYear > year || asOf.getUTCFullYear() < year || rule.annualDays <= 0) return [];
  const first = joinYear === year ? joiningDate.getUTCMonth() : 0;
  if (rule.accrual === 'UPFRONT') return [{ key: 'y', days: roundHalf((rule.annualDays * (12 - first)) / 12) }];
  const last = asOf.getUTCFullYear() > year ? 11 : asOf.getUTCMonth();
  const out: { key: string; days: number }[] = [];
  for (let m = first; m <= last; m++) out.push({ key: `m${m + 1}`, days: round2(rule.annualDays / 12) });
  return out;
}

export type DayStatus =
  | 'PRESENT'
  | 'HALF_DAY'
  | 'ABSENT'
  | 'ON_LEAVE'
  | 'HALF_LEAVE'
  | 'HOLIDAY'
  | 'WEEKEND'
  | 'IN_PROGRESS'
  | 'MISSING_OUT'
  | 'NOT_CLOCKED_IN'
  | 'UPCOMING'
  | 'NOT_EMPLOYED';

export interface DayFacts {
  date: Date;
  today: Date;
  joiningDate: Date;
  lastWorkingDay: Date | null;
  workedMinutes: number;
  /** Clocked in and not yet out. */
  open: boolean;
  /** Approved leave on this date: 0, 0.5 or 1. */
  leave: number;
  isHoliday: boolean;
}

/** One status per day. Recorded work always wins over what the calendar expected. */
export function dayStatus(f: DayFacts, policy: WorkPolicy): DayStatus {
  const t = f.date.getTime();
  if (t < f.joiningDate.getTime() || (f.lastWorkingDay && t > f.lastWorkingDay.getTime())) return 'NOT_EMPLOYED';
  if (f.open) return t === f.today.getTime() ? 'IN_PROGRESS' : 'MISSING_OUT';
  if (f.workedMinutes >= policy.minFullDayMinutes) return 'PRESENT';
  const workday = policy.workdays.includes(f.date.getUTCDay());
  if (!workday || f.isHoliday) return f.workedMinutes >= policy.minHalfDayMinutes ? 'PRESENT' : f.isHoliday && workday ? 'HOLIDAY' : 'WEEKEND';
  if (f.leave >= 1) return 'ON_LEAVE';
  if (t > f.today.getTime()) return f.leave > 0 ? 'HALF_LEAVE' : 'UPCOMING';
  if (f.leave > 0) return f.workedMinutes >= policy.minHalfDayMinutes ? 'PRESENT' : 'HALF_LEAVE';
  if (f.workedMinutes >= policy.minHalfDayMinutes) return 'HALF_DAY';
  return t === f.today.getTime() ? 'NOT_CLOCKED_IN' : 'ABSENT';
}

/** The Monday of the week a date falls in. Timesheet weeks run Monday to Sunday. */
export function weekStartOf(date: Date): Date {
  return new Date(date.getTime() - ((date.getUTCDay() + 6) % 7) * DAY);
}

/** Minutes someone is expected to work on a date: a full day on a working day, less any approved leave. */
export function expectedMinutes(date: Date, f: { joiningDate: Date; lastWorkingDay: Date | null; leave: number }, policy: WorkPolicy, holidays: ReadonlySet<string>): number {
  const t = date.getTime();
  if (t < f.joiningDate.getTime() || (f.lastWorkingDay && t > f.lastWorkingDay.getTime())) return 0;
  if (!isWorkingDay(date, policy, holidays)) return 0;
  return Math.round(policy.minFullDayMinutes * (1 - Math.min(1, f.leave)));
}
