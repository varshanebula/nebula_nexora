import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_SETTINGS, computePayslip, settingsInput, type Structure } from './calc.js';
import { computeSettlement, gratuityYears, settlementInputs, type SettlementFacts } from './settlement-calc.js';

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const structure: Structure = { monthlyGross: 300_000, basicPercent: null, pf: true, esi: true, pt: true, tds: true, annualCtc: null, state: null };
const inputs = (over: object = {}) => settlementInputs.parse(over);
const base = (over: Partial<SettlementFacts> = {}): SettlementFacts => ({
  structure, settings: DEFAULT_SETTINGS, inputs: inputs(), salaryMonth: null, salary: null, leave: [], joiningDate: d('2022-05-15'), lastWorkingDay: d('2026-12-09'), loans: [], assetsHeld: [], ...over,
});
const line = (s: ReturnType<typeof computeSettlement>, code: string) => [...s.earnings, ...s.deductions].find((l) => l.code === code)?.amount;

test('settings saved before settlements existed still load, with defaults', () => {
  const { encashment: _e, gratuity: _g, ...older } = DEFAULT_SETTINGS;
  const parsed = settingsInput.parse(older);
  assert.deepEqual(parsed.encashment, { basis: 'BASIC', divisor: 30 });
  assert.deepEqual(parsed.gratuity, { enabled: true, minYears: 5 });
});

test('gratuity years: completed years, six months or more rounds up, nothing below the qualifying period', () => {
  assert.equal(gratuityYears(d('2022-05-15'), d('2026-12-09'), 5), null); // 4 years 6 months
  assert.equal(gratuityYears(d('2021-01-10'), d('2026-01-09'), 5), null); // one day short of 5 years
  assert.equal(gratuityYears(d('2021-01-10'), d('2026-01-10'), 5), 5);
  assert.equal(gratuityYears(d('2020-01-10'), d('2026-07-09'), 5), 6); // 6 years 5 months
  assert.equal(gratuityYears(d('2020-01-10'), d('2026-07-10'), 5), 7); // 6 years 6 months
});

test('the final month is paid by payslip rules, and loans are taken in full instead of by instalment', () => {
  const salary = computePayslip({ structure, settings: DEFAULT_SETTINGS, calendarDays: 31, employedDays: 9, lopDays: 0, adjustments: [], loans: [] });
  const s = computeSettlement(base({ salary, salaryMonth: '2026-12', loans: [{ id: 'a', label: 'Advance', outstanding: 40_000 }] }));
  assert.equal(s.salary?.payableDays, 9);
  assert.equal(line(s, 'BASIC'), salary.earnings[0]!.amount);
  assert.equal(line(s, 'LOAN'), 40_000);
  assert.deepEqual(s.loanRepayments, [{ loanId: 'a', amount: 40_000 }]);
  assert.equal(Math.round(s.net * 100), Math.round((salary.net - 40_000) * 100));
});

test('a month already paid by payroll adds nothing', () => {
  const s = computeSettlement(base());
  assert.equal(s.salary, null);
  assert.equal(s.gross, 0);
  assert.equal(s.net, 0);
});

test('unused leave is paid at a day of basic pay, or of gross if configured', () => {
  const leave = [{ leaveTypeId: 'el', name: 'Earned leave', days: 14.5 }, { leaveTypeId: 'x', name: 'Other', days: 0 }];
  const s = computeSettlement(base({ leave }));
  assert.equal(line(s, 'ENCASH'), 58_000); // 14.5 × 1,20,000 / 30
  assert.deepEqual(s.encashed.map((e) => e.leaveTypeId), ['el']);
  const gross = computeSettlement(base({ leave, settings: { ...DEFAULT_SETTINGS, encashment: { basis: 'GROSS', divisor: 30 } } }));
  assert.equal(line(gross, 'ENCASH'), 145_000);
});

test('gratuity is fifteen days of basic pay per year on a 26-day month', () => {
  const s = computeSettlement(base({ joiningDate: d('2020-01-10') })); // 6 years 10 months → 7
  assert.equal(s.gratuityYears, 7);
  assert.equal(line(s, 'GRATUITY'), Math.round((15 / 26) * 120_000 * 7));
  assert.equal(line(computeSettlement(base({ joiningDate: d('2020-01-10'), settings: { ...DEFAULT_SETTINGS, gratuity: { enabled: false, minYears: 5 } } })), 'GRATUITY'), undefined);
  assert.equal(line(computeSettlement(base()), 'GRATUITY'), undefined); // under five years
});

test('notice not served and manual items', () => {
  const s = computeSettlement(base({ inputs: inputs({ noticeShortfallDays: 5, otherEarnings: [{ label: 'Bonus due', amount: 25_000 }], otherDeductions: [{ label: 'Laptop not returned', amount: 60_000 }] }) }));
  assert.equal(line(s, 'NOTICE'), 50_000); // 5 × 3,00,000 / 30
  assert.equal(s.gross, 25_000);
  assert.equal(s.totalDeductions, 110_000);
  assert.equal(s.net, -85_000); // the employee owes the company
});

test('inputs are validated', () => {
  assert.equal(settlementInputs.safeParse({ noticeShortfallDays: 2.3 }).success, false);
  assert.equal(settlementInputs.safeParse({ otherDeductions: [{ label: 'x', amount: 10 }] }).success, false);
  assert.equal(settlementInputs.safeParse({ otherDeductions: [{ label: 'Card', amount: 0 }] }).success, false);
});
