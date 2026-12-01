/**
 * Time-zone helpers. Attendance happens at a wall-clock time in the
 * organisation's zone, while calendar dates are stored as UTC midnight.
 * These convert between the two without a date library.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();

function wallClock(tz: string, at: Date) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    formatters.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return { year: Number(p.year), month: Number(p.month), day: Number(p.day), hour: Number(p.hour), minute: Number(p.minute) };
}

export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The calendar date it is in `tz` at instant `at`, as UTC midnight. */
export function localDate(tz: string, at: Date = new Date()): Date {
  const w = wallClock(tz, at);
  return new Date(Date.UTC(w.year, w.month - 1, w.day));
}

/** "HH:mm" in `tz`. */
export function localTime(tz: string, at: Date): string {
  const w = wallClock(tz, at);
  return `${String(w.hour).padStart(2, '0')}:${String(w.minute).padStart(2, '0')}`;
}

/** The instant at which the clock in `tz` shows `hhmm` on calendar date `date` (UTC midnight). */
export function zonedTime(tz: string, date: Date, hhmm: string): Date {
  const [h, m] = hhmm.split(':').map(Number);
  const wanted = date.getTime() + (h! * 60 + m!) * 60_000; // the wall-clock reading, as if it were UTC
  const offsetAt = (instant: number) => {
    const w = wallClock(tz, new Date(instant));
    return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) - instant;
  };
  let result = wanted - offsetAt(wanted);
  // A second pass settles times near a daylight-saving change.
  result = wanted - offsetAt(result);
  return new Date(result);
}
