import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_SETTINGS, computePayslip, ctcParts, grossFromCtc, monthlyComponents, professionalTax, stateRulesInput, type StateRules, type Structure } from './calc.js';

const s = (monthlyGross: number, over: Partial<Structure> = {}): Structure => ({ monthlyGross, basicPercent: null, pf: true, esi: true, pt: true, tds: true, annualCtc: null, state: null, ...over });
const monthly: StateRules = stateRulesInput.parse({
  pt: { enabled: true, frequency: 'MONTHLY', slabs: [{ upTo: 24_999, amount: 0 }, { upTo: null, amount: 200, monthAmounts: [{ month: 2, amount: 300 }] }] },
  lwf: { enabled: true, employee: 20, employer: 40, months: [12] },
});
const halfYearly: StateRules = stateRulesInput.parse({
  pt: { enabled: true, frequency: 'HALF_YEARLY', deductIn: [9, 3], slabs: [{ upTo: 21_000, amount: 0 }, { upTo: 75_000, amount: 1_025 }, { upTo: null, amount: 1_250 }] },
  lwf: { enabled: false, employee: 0, employer: 0, months: [] },
});
const line = (lines: { code: string; amount: number }[], code: string) => lines.find((l) => l.code === code)?.amount ?? 0;
const pay = (over: Partial<Parameters<typeof computePayslip>[0]>) => computePayslip({ structure: s(100_000), settings: DEFAULT_SETTINGS, calendarDays: 30, employedDays: 30, lopDays: 0, adjustments: [], loans: [], ...over });

test('monthly professional tax follows the slab, with a different amount in a named month', () => {
  assert.equal(professionalTax(monthly.pt, 20_000, 20_000, 6), 0);
  assert.equal(professionalTax(monthly.pt, 60_000, 60_000, 6), 200);
  assert.equal(professionalTax(monthly.pt, 60_000, 60_000, 2), 300);
  assert.equal(professionalTax(monthly.pt, 0, 60_000, 6), 0, 'nothing earned, nothing deducted');
});

test('half-yearly professional tax is charged on six months of pay, only in its deduction months', () => {
  assert.equal(professionalTax(halfYearly.pt, 10_000, 10_000, 9), 1_025, '60,000 over the half-year');
  assert.equal(professionalTax(halfYearly.pt, 3_000, 3_000, 9), 0);
  assert.equal(professionalTax(halfYearly.pt, 100_000, 100_000, 9), 1_250);
  assert.equal(professionalTax(halfYearly.pt, 100_000, 100_000, 10), 0, 'not a deduction month');
  const spread = { ...halfYearly.pt, deductIn: [4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3] };
  assert.equal(professionalTax(spread, 100_000, 100_000, 5), 208, 'spread evenly over the six months of the half-year');
});

test('rules must have rising slabs, an open last slab, and months when they need them', () => {
  const bad = (over: object) => stateRulesInput.safeParse({ pt: { enabled: true, frequency: 'MONTHLY', slabs: [{ upTo: null, amount: 200 }], ...over }, lwf: { enabled: false, employee: 0, employer: 0, months: [] } }).success;
  assert.equal(bad({}), true);
  assert.equal(bad({ slabs: [{ upTo: 20_000, amount: 0 }] }), false, 'no open last slab');
  assert.equal(bad({ slabs: [{ upTo: 30_000, amount: 0 }, { upTo: 20_000, amount: 100 }, { upTo: null, amount: 200 }] }), false, 'not rising');
  assert.equal(bad({ frequency: 'HALF_YEARLY' }), false, 'no deduction months');
  assert.equal(stateRulesInput.safeParse({ pt: monthly.pt, lwf: { enabled: true, employee: 20, employer: 40, months: [] } }).success, false);
});

test('a payslip uses the state rules it is given, and deducts nothing when the state is unknown', () => {
  const dec = pay({ stateRules: monthly, month: 12 });
  assert.equal(line(dec.deductions, 'PT'), 200);
  assert.equal(line(dec.deductions, 'LWF'), 20);
  assert.equal(line(dec.employer, 'LWF_ER'), 40);
  assert.equal(line(pay({ stateRules: monthly, month: 6 }).deductions, 'LWF'), 0);
  const none = pay({ stateRules: null, month: 12 });
  assert.equal(line(none.deductions, 'PT') + line(none.deductions, 'LWF'), 0);
  assert.equal(line(pay({}).deductions, 'PT'), 200, 'older runs without state rules keep the organisation-wide slab');
  assert.equal(line(pay({ structure: s(100_000, { pt: false }), stateRules: monthly, month: 12 }).deductions, 'LWF'), 0, 'not applicable to this person');
});

test('a salary change during the month pays each part on its own salary', () => {
  const slip = pay({ structure: s(120_000), parts: [{ structure: s(90_000), employedDays: 15, lopDays: 0 }, { structure: s(120_000), employedDays: 15, lopDays: 0 }], stateRules: null });
  assert.equal(slip.gross, 105_000);
  assert.equal(slip.payableDays, 30);
  assert.equal(line(slip.earnings, 'BASIC'), 42_000);
  assert.equal(slip.monthlyGross, 120_000, 'the payslip states the salary in force at the end');
  const withLop = pay({ structure: s(120_000), parts: [{ structure: s(90_000), employedDays: 15, lopDays: 3 }, { structure: s(120_000), employedDays: 15, lopDays: 0 }], stateRules: null });
  assert.equal(withLop.gross, 96_000, 'unpaid days cost what was being earned on those days');
  assert.equal(withLop.lopDays, 3);
  assert.equal(withLop.payableDays, 27);
});

test('allowances come out of gross before the special allowance and never exceed it', () => {
  const settings = { ...DEFAULT_SETTINGS, allowances: [{ label: 'Conveyance', kind: 'FIXED' as const, value: 1_600 }, { label: 'Leave travel', kind: 'PERCENT_OF_BASIC' as const, value: 10 }] };
  assert.deepEqual(monthlyComponents(s(100_000), settings), { basic: 40_000, hra: 20_000, allowances: [{ label: 'Conveyance', amount: 1_600 }, { label: 'Leave travel', amount: 4_000 }], special: 34_400 });
  const tight = monthlyComponents(s(100_000, { basicPercent: 66 }), settings);
  assert.equal(tight.basic + tight.hra + tight.allowances.reduce((n, a) => n + a.amount, 0) + tight.special, 100_000);
  assert.equal(tight.special, 0);
  const slip = computePayslip({ structure: s(100_000), settings, calendarDays: 30, employedDays: 15, lopDays: 0, adjustments: [], loans: [], stateRules: null });
  assert.equal(slip.gross, 50_000);
  assert.equal(slip.earnings.find((l) => l.label === 'Conveyance')?.amount, 800);
});

test('a yearly cost-to-company turns into a monthly gross that never exceeds it', () => {
  const r = grossFromCtc(1_200_000, s(0), DEFAULT_SETTINGS);
  assert.equal(r.monthlyGross, 96_347);
  assert.equal(r.employerPf, 1_800);
  assert.ok(r.monthlyCtc <= 100_000 && r.monthlyCtc > 99_990);
  const bare = grossFromCtc(1_200_000, s(0), { ...DEFAULT_SETTINGS, ctc: { employerPf: false, employerEsi: false, gratuity: false } });
  assert.equal(bare.monthlyGross, 100_000, 'when CTC is just gross');
  const low = grossFromCtc(240_000, s(0), DEFAULT_SETTINGS);
  assert.ok(ctcParts(s(low.monthlyGross), DEFAULT_SETTINGS).monthlyCtc <= 20_000.5 && low.employerEsi > 0, 'employer ESI counted below its ceiling');
  for (const ctc of [300_000, 262_000, 270_000, 600_000, 2_400_000]) assert.ok(grossFromCtc(ctc, s(0), DEFAULT_SETTINGS).monthlyCtc <= ctc / 12 + 0.5, `CTC ${ctc} is not exceeded`);
});
