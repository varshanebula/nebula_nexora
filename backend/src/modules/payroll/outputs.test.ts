import assert from 'node:assert/strict';
import { test } from 'node:test';
import { csv, inWords, payslipPdf } from './pdf.js';

test('amounts are written in words the Indian way', () => {
  assert.equal(inWords(0), 'Zero rupees');
  assert.equal(inWords(19), 'Nineteen rupees');
  assert.equal(inWords(123456.5), 'One lakh twenty-three thousand four hundred fifty-six rupees and fifty paise');
  assert.equal(inWords(20000000), 'Two crore rupees');
  assert.equal(inWords(100000.01), 'One lakh rupees and one paise');
  assert.equal(inWords(-1500), 'Minus one thousand five hundred rupees');
});

test('csv quotes text, keeps numbers bare and neutralises formulas', () => {
  assert.equal(csv([['Name', 'Amount'], ['Rao, "Adi"', 12.5]]), '"Name","Amount"\r\n"Rao, ""Adi""",12.5\r\n');
  assert.equal(csv([['=HYPERLINK("http://x")'], ['+1'], ['-2'], ['@x']]), '"\'=HYPERLINK(""http://x"")"\r\n"\'+1"\r\n"\'-2"\r\n"\'@x"\r\n');
});

test('a payslip renders to a PDF', async () => {
  const pdf = await payslipPdf({
    organization: 'Example Ltd', address: null, monthLabel: 'November 2026', status: null, draft: true, identity: [['Employee', 'A Person']],
    earnings: [{ code: 'BASIC', label: 'Basic pay', amount: 40000 }], deductions: [], employer: [], gross: 40000, totalDeductions: 0, net: 40000, tax: null,
  });
  assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');
  assert.ok(pdf.length > 1000);
});
