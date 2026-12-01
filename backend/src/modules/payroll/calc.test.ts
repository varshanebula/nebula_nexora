import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_SETTINGS, annualTax, computePayslip, monthlyComponents, type PayInput, type Structure } from './calc.js';

const s = (monthlyGross: number, over: Partial<Structure> = {}): Structure => ({ monthlyGross, basicPercent: null, pf: true, esi: true, pt: true, tds: true, annualCtc: null, state: null, ...over });
const pay = (over: Partial<PayInput>) => computePayslip({ structure: s(100_000), settings: DEFAULT_SETTINGS, calendarDays: 30, employedDays: 30, lopDays: 0, adjustments: [], loans: [], ...over });
const line = (p: ReturnType<typeof pay>, code: string) => [...p.earnings, ...p.deductions, ...p.employer].find((l) => l.code === code)?.amount;

test('gross is split into basic, HRA and a special allowance that absorbs the remainder', () => {
  assert.deepEqual(monthlyComponents(s(100_000), DEFAULT_SETTINGS), { basic: 40_000, hra: 20_000, allowances: [], special: 40_000 });
  assert.deepEqual(monthlyComponents(s(33_333.33), DEFAULT_SETTINGS), { basic: 13_333.33, hra: 6_666.67, allowances: [], special: 13_333.33 });
  assert.deepEqual(monthlyComponents(s(100_000, { basicPercent: 50 }), DEFAULT_SETTINGS), { basic: 50_000, hra: 25_000, allowances: [], special: 25_000 });
});

test('a full month', () => {
  const p = pay({});
  assert.equal(p.gross, 100_000);
  assert.equal(line(p, 'PF'), 1_800); // 12% of the 15,000 ceiling, not of basic
  assert.equal(line(p, 'PF_ER'), 1_800);
  assert.equal(line(p, 'ESI'), undefined); // above the ESI ceiling
  assert.equal(line(p, 'PT'), 200);
  // 12,00,000 a year less 75,000 standard deduction is under the rebate limit: no tax.
  assert.equal(line(p, 'TDS'), undefined);
  assert.equal(p.net, 98_000);
  assert.equal(p.employerCost, 101_800);
});

test('unpaid days reduce every fixed component in proportion, and the parts still add up', () => {
  const p = pay({ lopDays: 3 });
  assert.equal(p.payableDays, 27);
  assert.equal(p.gross, 90_000);
  assert.equal(p.earnings.reduce((n, l) => n + l.amount, 0), p.gross);
  const odd = pay({ structure: s(77_777.77), calendarDays: 31, lopDays: 2.5 });
  assert.equal(Math.round(odd.earnings.reduce((n, l) => n + l.amount, 0) * 100), Math.round(odd.gross * 100));
});

test('someone who joined or left mid-month is paid for the days they were employed', () => {
  const p = pay({ employedDays: 15 });
  assert.equal(p.payableDays, 15);
  assert.equal(p.gross, 50_000);
  assert.equal(pay({ employedDays: 10, lopDays: 12 }).payableDays, 0);
  assert.equal(pay({ employedDays: 10, lopDays: 12 }).net, 0);
});

test('ESI applies at or below the ceiling and is rounded up to the rupee', () => {
  const p = pay({ structure: s(20_000) });
  assert.equal(line(p, 'ESI'), 150);
  assert.equal(line(p, 'ESI_ER'), 650);
  assert.equal(line(p, 'PT'), undefined); // under the professional tax threshold
  assert.equal(line(pay({ structure: s(20_001), lopDays: 1 }), 'ESI'), 146); // 19,334.30 × 0.75% = 145.007…, rounded up
  assert.equal(line(pay({ structure: s(21_001) }), 'ESI'), undefined);
});

test('income tax is projected for the year, with rebate, slabs and cess', () => {
  assert.equal(annualTax(1_275_000, DEFAULT_SETTINGS.tds), 0); // taxable exactly at the rebate limit
  // 24,00,000 gross → 23,25,000 taxable: 20k + 40k + 60k + 80k + 81,250 = 2,81,250, plus 4% cess.
  assert.equal(annualTax(2_400_000, DEFAULT_SETTINGS.tds), 292_500);
  assert.equal(line(pay({ structure: s(200_000) }), 'TDS'), 24_375);
  assert.equal(line(pay({ structure: s(200_000, { tds: false }) }), 'TDS'), undefined);
  assert.equal(line(pay({ structure: s(200_000), employedDays: 15 }), 'TDS'), 12_188); // half a month, half the tax
});

test('a person can be exempt from each statutory deduction', () => {
  const p = pay({ structure: s(200_000, { pf: false, esi: false, pt: false, tds: false }) });
  assert.equal(p.deductions.length, 0);
  assert.equal(p.net, 200_000);
  assert.equal(p.employerCost, 200_000);
});

test('one-off earnings and deductions', () => {
  const p = pay({ adjustments: [{ label: 'Referral bonus', amount: 10_000, isEarning: true }, { label: 'Laptop damage', amount: 2_500, isEarning: false }] });
  assert.equal(p.gross, 110_000);
  assert.equal(p.net, 110_000 - 1_800 - 200 - 2_500);
});

test('loan repayments never exceed what is owed or what is left to pay', () => {
  const p = pay({ loans: [{ id: 'a', label: 'Advance', emi: 10_000, outstanding: 4_000 }, { id: 'b', label: 'Loan', emi: 5_000, outstanding: 50_000 }] });
  assert.deepEqual(p.loanRepayments, [{ loanId: 'a', amount: 4_000 }, { loanId: 'b', amount: 5_000 }]);
  assert.equal(p.net, 98_000 - 9_000);
  const short = pay({ employedDays: 1, structure: s(30_000, { pf: false, esi: false, pt: false, tds: false }), loans: [{ id: 'a', label: 'Advance', emi: 5_000, outstanding: 50_000 }] });
  assert.deepEqual(short.loanRepayments, [{ loanId: 'a', amount: 1_000 }]);
  assert.equal(short.net, 0);
});
