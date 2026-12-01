import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_SETTINGS, NOTHING_DECLARED, annualTax, computePayslip, monthlyComponents, taxForMonth, type Structure, type TaxContext } from './calc.js';

const s = (monthlyGross: number, over: Partial<Structure> = {}): Structure => ({ monthlyGross, basicPercent: null, pf: true, esi: true, pt: true, tds: true, annualCtc: null, state: null, ...over });
const zero = { taxable: 0, tds: 0, basic: 0, hra: 0, pf: 0, pt: 0 };
const ctx = (over: Partial<TaxContext> = {}): TaxContext => ({ regime: 'NEW', monthsAfter: 11, soFar: zero, assumedMonths: 0, declared: NOTHING_DECLARED, ...over });
const month = (gross: number, c: TaxContext, pt = 0) => {
  const m = monthlyComponents(s(gross), DEFAULT_SETTINGS);
  return taxForMonth({ structure: s(gross), settings: DEFAULT_SETTINGS, ctx: c, now: { taxable: gross, basic: m.basic, hra: m.hra, pf: 1_800, pt } });
};

test('a steady salary pays a twelfth of the year\'s tax each month', () => {
  const april = month(150_000, ctx());
  assert.equal(april.working.taxForYear, annualTax(1_800_000, DEFAULT_SETTINGS.tds));
  assert.equal(april.amount, 12_567);
  assert.equal(april.working.monthsLeft, 12);
  assert.equal(month(100_000, ctx()).amount, 0, 'nothing below the rebate limit');
});

test('a raise during the year is caught up over the months that remain', () => {
  // April to September at 1,00,000 (no tax due), then 1,50,000 from October.
  const october = month(150_000, ctx({ monthsAfter: 5, soFar: { ...zero, taxable: 600_000 } }));
  assert.equal(october.working.income, 1_500_000);
  assert.equal(october.working.taxForYear, 97_500);
  assert.equal(october.amount, 16_250, 'the whole year\'s tax over six months');
});

test('tax already deducted, here or by a previous employer, is not deducted again', () => {
  const r = month(150_000, ctx({ monthsAfter: 5, soFar: { ...zero, taxable: 600_000, tds: 30_000 } }));
  assert.equal(r.amount, 11_250);
  const over = month(150_000, ctx({ monthsAfter: 5, soFar: { ...zero, taxable: 600_000, tds: 500_000 } }));
  assert.equal(over.amount, 0, 'never negative: a refund is claimed in the tax return');
});

test('months paid before this system was used are assumed to have had their share deducted', () => {
  const december = month(150_000, ctx({ monthsAfter: 3, assumedMonths: 8 }));
  assert.equal(december.working.income, 1_800_000);
  assert.equal(december.amount, 12_567);
  assert.equal(december.working.assumedMonths, 8);
});

test('someone in their last month pays whatever is left for the year', () => {
  const r = month(150_000, ctx({ monthsAfter: 0, soFar: { ...zero, taxable: 1_200_000, tds: 40_000 } }));
  assert.equal(r.working.income, 1_350_000);
  assert.equal(r.amount, Math.round(annualTax(1_350_000, DEFAULT_SETTINGS.tds) - 40_000));
});

test('the old regime takes off what was declared, each up to its limit', () => {
  const declared = { ...NOTHING_DECLARED, c80: 100_000, d80: 30_000, annualRent: 300_000 };
  const r = month(100_000, ctx({ regime: 'OLD', declared }), 200);
  const amount = (label: string) => r.working.reductions.find((x) => x.label.startsWith(label))?.amount ?? 0;
  assert.equal(amount('Standard deduction'), 50_000);
  assert.equal(amount('House rent exemption'), 192_000, 'the least of HRA received, rent above a tenth of basic, and 40% of basic');
  assert.equal(amount('Section 80C'), 121_600, 'declared investments plus the year\'s provident fund');
  assert.equal(amount('Section 80D'), 25_000, 'capped');
  assert.equal(amount('Professional tax'), 200);
  assert.equal(r.working.taxableIncome, 811_200);
  assert.equal(r.working.taxForYear, 77_729.6);
  assert.equal(r.amount, 6_477);
  const metro = month(100_000, ctx({ regime: 'OLD', declared: { ...declared, metro: true } }));
  assert.equal(metro.working.reductions.find((x) => x.label.startsWith('House rent'))?.amount, 240_000, 'a metro city allows half of basic, so HRA received becomes the limit');
  const capped = month(100_000, ctx({ regime: 'OLD', declared: { ...NOTHING_DECLARED, c80: 500_000 } }));
  assert.equal(capped.working.reductions.find((x) => x.label.startsWith('Section 80C'))?.amount, 150_000);
});

test('the new regime ignores declarations', () => {
  const r = month(150_000, ctx({ declared: { ...NOTHING_DECLARED, c80: 150_000, annualRent: 600_000 } }));
  assert.equal(r.amount, 12_567);
  assert.equal(r.working.reductions.length, 1);
});

test('a payslip works tax out from the year, and leaves repaid expenses out of income', () => {
  const base = { structure: s(150_000), settings: DEFAULT_SETTINGS, calendarDays: 30, employedDays: 30, lopDays: 0, loans: [], stateRules: null, month: 6, tax: ctx() };
  const plain = computePayslip({ ...base, adjustments: [] });
  assert.equal(plain.deductions.find((l) => l.code === 'TDS')?.amount, 12_567);
  assert.equal(plain.tax?.regime, 'NEW');
  const expense = computePayslip({ ...base, adjustments: [{ label: 'Expense: taxi', amount: 50_000, isEarning: true, taxable: false }] });
  assert.equal(expense.gross, 200_000);
  assert.equal(expense.deductions.find((l) => l.code === 'TDS')?.amount, 12_567, 'the reimbursement is paid but not taxed');
  const bonus = computePayslip({ ...base, adjustments: [{ label: 'Bonus', amount: 120_000, isEarning: true }] });
  assert.equal(bonus.tax?.income, 1_920_000);
  assert.ok((bonus.deductions.find((l) => l.code === 'TDS')?.amount ?? 0) > 12_567, 'a bonus raises the year\'s income and so this month\'s tax');
  const preview = computePayslip({ ...base, tax: undefined, adjustments: [] });
  assert.equal(preview.tax, undefined, 'a preview has no year to work from');
  assert.equal(preview.deductions.find((l) => l.code === 'TDS')?.amount, 12_567);
});
