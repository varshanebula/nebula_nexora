import assert from 'node:assert/strict';
import { test } from 'node:test';
import { zonedTime, localDate, localTime } from '../../shared/tz.js';
import { DEFAULT_POLICY, countLeaveDays, dayStatus, expectedMinutes, grantsFor, leaveFraction, parseDate, weekStartOf, type DayFacts } from './calc.js';

const d = parseDate;
const none = new Set<string>();
const span = (a: string, b: string, startHalf = false, endHalf = false) => ({ startDate: d(a), endDate: d(b), startHalf, endHalf });

test('leave days skip weekends and holidays', () => {
  // Mon 7 Dec 2026 … Fri 11 Dec 2026
  assert.equal(countLeaveDays(span('2026-12-07', '2026-12-11'), DEFAULT_POLICY, none), 5);
  assert.equal(countLeaveDays(span('2026-12-04', '2026-12-08'), DEFAULT_POLICY, none), 3); // Fri, (Sat, Sun), Mon, Tue
  assert.equal(countLeaveDays(span('2026-12-07', '2026-12-11'), DEFAULT_POLICY, new Set(['2026-12-09'])), 4);
  assert.equal(countLeaveDays(span('2026-12-05', '2026-12-06'), DEFAULT_POLICY, none), 0); // a weekend costs nothing
});

test('half days', () => {
  assert.equal(countLeaveDays(span('2026-12-07', '2026-12-07', true), DEFAULT_POLICY, none), 0.5);
  assert.equal(countLeaveDays(span('2026-12-07', '2026-12-07', true, true), DEFAULT_POLICY, none), 0.5); // not zero
  assert.equal(countLeaveDays(span('2026-12-07', '2026-12-09', true, true), DEFAULT_POLICY, none), 2);
  assert.equal(countLeaveDays(span('2026-12-05', '2026-12-07', true), DEFAULT_POLICY, none), 1); // half flag on a Saturday is ignored
  assert.equal(leaveFraction(span('2026-12-07', '2026-12-09', true), d('2026-12-07')), 0.5);
  assert.equal(leaveFraction(span('2026-12-07', '2026-12-09', true), d('2026-12-08')), 1);
  assert.equal(leaveFraction(span('2026-12-07', '2026-12-09'), d('2026-12-10')), 0);
});

test('upfront grants are pro-rated for joiners and wait for the joining date', () => {
  const rule = { annualDays: 12, accrual: 'UPFRONT' as const };
  assert.deepEqual(grantsFor(rule, 2026, d('2020-03-01'), d('2026-02-01')), [{ key: 'y', days: 12 }]);
  assert.deepEqual(grantsFor(rule, 2026, d('2026-07-15'), d('2026-08-01')), [{ key: 'y', days: 6 }]);
  assert.deepEqual(grantsFor(rule, 2026, d('2026-07-15'), d('2026-07-01')), []); // not joined yet
  assert.deepEqual(grantsFor(rule, 2026, d('2027-01-10'), d('2027-02-01')), []);
});

test('monthly grants cover each month worked so far, and all twelve for a past year', () => {
  const rule = { annualDays: 18, accrual: 'MONTHLY' as const };
  assert.equal(grantsFor(rule, 2026, d('2020-01-01'), d('2026-03-20')).length, 3);
  assert.deepEqual(grantsFor(rule, 2026, d('2026-02-10'), d('2026-03-20')), [{ key: 'm2', days: 1.5 }, { key: 'm3', days: 1.5 }]);
  assert.equal(grantsFor(rule, 2025, d('2020-01-01'), d('2026-03-20')).length, 12);
  assert.equal(grantsFor(rule, 2027, d('2020-01-01'), d('2026-03-20')).length, 0);
});

test('day status', () => {
  const base: DayFacts = { date: d('2026-12-08'), today: d('2026-12-10'), joiningDate: d('2020-01-01'), lastWorkingDay: null, workedMinutes: 0, open: false, leave: 0, isHoliday: false };
  const s = (over: Partial<DayFacts>) => dayStatus({ ...base, ...over }, DEFAULT_POLICY);
  assert.equal(s({}), 'ABSENT');
  assert.equal(s({ workedMinutes: 500 }), 'PRESENT');
  assert.equal(s({ workedMinutes: 300 }), 'HALF_DAY');
  assert.equal(s({ leave: 1 }), 'ON_LEAVE');
  assert.equal(s({ leave: 0.5, workedMinutes: 250 }), 'PRESENT'); // half leave + half work
  assert.equal(s({ leave: 0.5 }), 'HALF_LEAVE');
  assert.equal(s({ isHoliday: true }), 'HOLIDAY');
  assert.equal(s({ date: d('2026-12-06') }), 'WEEKEND');
  assert.equal(s({ date: d('2026-12-06'), workedMinutes: 300 }), 'PRESENT'); // worked on a Sunday
  assert.equal(s({ open: true }), 'MISSING_OUT');
  assert.equal(s({ date: d('2026-12-10'), open: true }), 'IN_PROGRESS');
  assert.equal(s({ date: d('2026-12-10') }), 'NOT_CLOCKED_IN');
  assert.equal(s({ date: d('2026-12-11') }), 'UPCOMING');
  assert.equal(s({ joiningDate: d('2026-12-09') }), 'NOT_EMPLOYED');
  assert.equal(s({ lastWorkingDay: d('2026-12-07') }), 'NOT_EMPLOYED');
});

test('time zones', () => {
  // 20:00 UTC on 9 Dec is already 10 Dec in India.
  assert.equal(localDate('Asia/Kolkata', new Date('2026-12-09T20:00:00Z')).toISOString(), '2026-12-10T00:00:00.000Z');
  assert.equal(localTime('Asia/Kolkata', new Date('2026-12-09T20:00:00Z')), '01:30');
  assert.equal(zonedTime('Asia/Kolkata', d('2026-12-10'), '09:30').toISOString(), '2026-12-10T04:00:00.000Z');
  assert.equal(zonedTime('America/New_York', d('2026-07-01'), '09:00').toISOString(), '2026-07-01T13:00:00.000Z'); // daylight time
  assert.equal(zonedTime('America/New_York', d('2026-12-01'), '09:00').toISOString(), '2026-12-01T14:00:00.000Z');
});

test('weeks start on Monday', () => {
  assert.equal(weekStartOf(d('2026-12-09')).toISOString().slice(0, 10), '2026-12-07'); // Wednesday
  assert.equal(weekStartOf(d('2026-12-07')).toISOString().slice(0, 10), '2026-12-07'); // Monday
  assert.equal(weekStartOf(d('2026-12-13')).toISOString().slice(0, 10), '2026-12-07'); // Sunday
});

test('expected working time', () => {
  const f = { joiningDate: d('2026-12-08'), lastWorkingDay: d('2026-12-18'), leave: 0 };
  assert.equal(expectedMinutes(d('2026-12-09'), f, DEFAULT_POLICY, none), 480);
  assert.equal(expectedMinutes(d('2026-12-09'), { ...f, leave: 0.5 }, DEFAULT_POLICY, none), 240);
  assert.equal(expectedMinutes(d('2026-12-09'), { ...f, leave: 1 }, DEFAULT_POLICY, none), 0);
  assert.equal(expectedMinutes(d('2026-12-12'), f, DEFAULT_POLICY, none), 0); // Saturday
  assert.equal(expectedMinutes(d('2026-12-09'), f, DEFAULT_POLICY, new Set(['2026-12-09'])), 0); // holiday
  assert.equal(expectedMinutes(d('2026-12-07'), f, DEFAULT_POLICY, none), 0); // before joining
  assert.equal(expectedMinutes(d('2026-12-21'), f, DEFAULT_POLICY, none), 0); // after leaving
});
