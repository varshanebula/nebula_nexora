import PDFDocument from 'pdfkit';
import type { Line, TaxWorking } from './calc.js';

/**
 * Payslip and tax-statement PDFs, and the CSV writer for payroll files. Pure layout: everything printed is passed in,
 * nothing is looked up here. Built-in fonts only, so no font files are needed
 * (they have no rupee sign, hence "Rs.").
 */

export type Cell = string | number;
/** CSV with every text cell quoted. Text that a spreadsheet would run as a formula is neutralised. */
export const csv = (rows: Cell[][]) => rows.map((r) => r.map((c) => (typeof c === 'number' ? String(c) : `"${(/^[=+\-@\t\r]/.test(c) ? `'${c}` : c).replace(/"/g, '""')}"`)).join(',')).join('\r\n') + '\r\n';

const MARGIN = 48;
const WIDTH = 595.28 - MARGIN * 2; // A4
const GREY = '#667085';
const RULE = '#d0d5dd';
const inr = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const rupees = (n: number) => `Rs. ${inr.format(n)}`;

const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const below100 = (n: number) => (n < 20 ? ONES[n]! : `${TENS[Math.floor(n / 10)]}${n % 10 ? `-${ONES[n % 10]}` : ''}`);
const below1000 = (n: number) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} hundred` : '', n % 100 ? below100(n % 100) : ''].filter(Boolean).join(' ');
/** An amount in words, in lakhs and crores: 123456.5 is "One lakh twenty-three thousand four hundred fifty-six rupees and fifty paise". */
export function inWords(amount: number): string {
  const rupeesPart = Math.floor(Math.abs(amount) + 1e-9);
  const paise = Math.round((Math.abs(amount) - rupeesPart) * 100);
  const parts: string[] = [];
  let rest = rupeesPart;
  for (const [size, name] of [[10_000_000, 'crore'], [100_000, 'lakh'], [1000, 'thousand']] as const) {
    const count = Math.floor(rest / size);
    if (count) parts.push(`${count >= 1000 ? inWords(count).replace(/ rupees.*$/, '').toLowerCase() : below1000(count)} ${name}`);
    rest %= size;
  }
  if (rest) parts.push(below1000(rest));
  const words = `${parts.join(' ') || 'zero'} rupees${paise ? ` and ${below100(paise)} paise` : ''}`;
  return `${amount < 0 ? 'Minus ' : ''}${words.charAt(0).toUpperCase()}${words.slice(1)}`.replace(/^Minus (.)/, (_, c: string) => `Minus ${c.toLowerCase()}`);
}

type Doc = InstanceType<typeof PDFDocument>;
const finish = (doc: Doc) => new Promise<Buffer>((resolve, reject) => {
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  doc.on('end', () => resolve(Buffer.concat(chunks)));
  doc.on('error', reject);
  doc.end();
});
const start = (title: string) => new PDFDocument({ size: 'A4', margin: MARGIN, info: { Title: title, Creator: 'NEXORA', Producer: 'NEXORA' } });
const rule = (doc: Doc, y = doc.y) => { doc.moveTo(MARGIN, y).lineTo(MARGIN + WIDTH, y).lineWidth(0.6).strokeColor(RULE).stroke(); };

/** Label-and-value pairs laid out in columns. Returns the y below the grid. */
function grid(doc: Doc, pairs: [string, string][], columns: number, top: number) {
  const w = WIDTH / columns;
  let y = top;
  for (let i = 0; i < pairs.length; i += columns) {
    let height = 0;
    pairs.slice(i, i + columns).forEach(([label, value], c) => {
      const x = MARGIN + c * w;
      doc.font('Helvetica').fontSize(7.5).fillColor(GREY).text(label, x, y, { width: w - 10 });
      doc.font('Helvetica').fontSize(9.5).fillColor('black').text(value, x, y + 10, { width: w - 10 });
      height = Math.max(height, doc.y - y);
    });
    y += height + 8;
  }
  return y;
}

/** A two-column table of lines with a bold total. Returns the y below it. */
function lines(doc: Doc, title: string, rows: Line[], totalLabel: string, total: number, x: number, w: number, top: number) {
  doc.font('Helvetica-Bold').fontSize(8).fillColor(GREY).text(title.toUpperCase(), x, top, { width: w, characterSpacing: 0.4 });
  let y = top + 16;
  const row = (label: string, value: string, bold = false) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).fillColor('black');
    const h = doc.heightOfString(label, { width: w - 100 });
    doc.text(label, x, y, { width: w - 100 });
    doc.text(value, x + w - 100, y, { width: 100, align: 'right' });
    y += h + 6;
  };
  if (!rows.length) { doc.font('Helvetica').fontSize(9.5).fillColor(GREY).text('None', x, y); y += 17; }
  for (const l of rows) {
    row(l.label, inr.format(l.amount));
    doc.moveTo(x, y - 3).lineTo(x + w, y - 3).lineWidth(0.4).strokeColor(RULE).stroke();
  }
  y += 3;
  row(totalLabel, inr.format(total), true);
  return y;
}

export interface PayslipPdf {
  organization: string;
  address: string | null;
  monthLabel: string;
  /** "Paid on 5 December 2026", "Approved, payment pending" or null for a draft. */
  status: string | null;
  draft: boolean;
  identity: [string, string][];
  earnings: Line[];
  deductions: Line[];
  employer: Line[];
  gross: number;
  totalDeductions: number;
  net: number;
  tax: (TaxWorking & { thisMonth: number }) | null;
}

export function payslipPdf(p: PayslipPdf): Promise<Buffer> {
  const doc = start(`Payslip ${p.monthLabel}`);
  if (p.draft) {
    doc.save().rotate(-35, { origin: [297, 421] }).font('Helvetica-Bold').fontSize(64).fillColor('#f2f4f7').text('DRAFT · NOT APPROVED', 0, 390, { width: 595, align: 'center' }).restore();
  }
  doc.font('Helvetica-Bold').fontSize(15).fillColor('black').text(p.organization, MARGIN, MARGIN, { width: WIDTH - 170 });
  if (p.address) doc.font('Helvetica').fontSize(8.5).fillColor(GREY).text(p.address, { width: WIDTH - 170 });
  const afterName = doc.y;
  doc.font('Helvetica-Bold').fontSize(11).fillColor('black').text(`Payslip · ${p.monthLabel}`, MARGIN + WIDTH - 170, MARGIN + 2, { width: 170, align: 'right' });
  doc.font('Helvetica').fontSize(8.5).fillColor(GREY).text(p.status ?? 'Draft, not yet approved', MARGIN + WIDTH - 170, doc.y + 2, { width: 170, align: 'right' });
  let y = Math.max(afterName, doc.y) + 12;
  rule(doc, y);
  y = grid(doc, p.identity, 4, y + 12);
  rule(doc, y);
  y += 14;
  const half = (WIDTH - 28) / 2;
  const left = lines(doc, 'Earnings', p.earnings, 'Gross pay', p.gross, MARGIN, half, y);
  const right = lines(doc, 'Deductions', p.deductions, 'Total deductions', p.totalDeductions, MARGIN + half + 28, half, y);
  y = Math.max(left, right) + 12;
  doc.roundedRect(MARGIN, y, WIDTH, 50, 6).fillColor('#f2f4f7').fill();
  doc.font('Helvetica-Bold').fontSize(10).fillColor('black').text('Take-home pay', MARGIN + 14, y + 11);
  doc.font('Helvetica').fontSize(8).fillColor(GREY).text(inWords(p.net), MARGIN + 14, y + 27, { width: WIDTH - 190, height: 20, ellipsis: true });
  doc.font('Helvetica-Bold').fontSize(17).fillColor('black').text(rupees(p.net), MARGIN + WIDTH - 184, y + 15, { width: 170, align: 'right' });
  y += 64;
  doc.font('Helvetica').fontSize(8.5).fillColor(GREY);
  if (p.employer.length) {
    doc.text(`Paid by your employer on top of this, not part of take-home pay: ${p.employer.map((l) => `${l.label.replace(' (employer)', '')} ${rupees(l.amount)}`).join(' · ')}.`, MARGIN, y, { width: WIDTH });
    y = doc.y + 10;
  }
  if (p.tax) {
    doc.font('Helvetica-Bold').fontSize(8).fillColor(GREY).text('HOW THIS MONTH\'S INCOME TAX WAS WORKED OUT', MARGIN, y, { characterSpacing: 0.4 });
    y = grid(doc, [
      ['Regime', p.tax.regime === 'OLD' ? 'Old regime' : 'New regime'],
      ['Expected income for the year', rupees(p.tax.income)],
      ['Taxable income', rupees(p.tax.taxableIncome)],
      ['Tax for the year', rupees(p.tax.taxForYear)],
      ['Already deducted', rupees(p.tax.alreadyDeducted)],
      ['Spread over', `${p.tax.monthsLeft} ${p.tax.monthsLeft === 1 ? 'month' : 'months'}`],
      ['Deducted this month', rupees(p.tax.thisMonth)],
    ], 4, y + 14);
  }
  doc.font('Helvetica').fontSize(7.5).fillColor(GREY).text('Tax and statutory deductions are calculated from the rates your organisation has set. This is a system-generated payslip and needs no signature.', MARGIN, Math.max(y + 6, 770), { width: WIDTH });
  return finish(doc);
}

export interface StatementPdf {
  financialYear: string;
  assessmentYear: string;
  employer: [string, string][];
  employee: [string, string][];
  months: { label: string; taxable: number; pf: number; pt: number; tds: number }[];
  previous: { employer: string; income: number; tds: number; verified: boolean } | null;
  /** The year's working from the most recent payslip, with the month it is from. */
  working: (TaxWorking & { asOf: string }) | null;
  generatedOn: string;
}

export function statementPdf(s: StatementPdf): Promise<Buffer> {
  const doc = start(`Tax statement ${s.financialYear}`);
  doc.font('Helvetica-Bold').fontSize(15).fillColor('black').text('Salary and tax statement', MARGIN, MARGIN);
  doc.font('Helvetica').fontSize(9.5).fillColor(GREY).text(`Financial year ${s.financialYear} · assessment year ${s.assessmentYear}`);
  let y = doc.y + 10;
  doc.roundedRect(MARGIN, y, WIDTH, 34, 6).fillColor('#fef0c7').fill();
  doc.font('Helvetica').fontSize(8.5).fillColor('#7a2e0e').text('This is not Form 16. It is a statement of what payroll paid and deducted, from the payslips on record. Form 16 is issued by your employer from the Income Tax Department\'s TRACES portal after the year\'s last quarterly return.', MARGIN + 10, y + 7, { width: WIDTH - 20 });
  y += 48;
  doc.font('Helvetica-Bold').fontSize(8).fillColor(GREY).text('EMPLOYER', MARGIN, y, { characterSpacing: 0.4 });
  y = grid(doc, s.employer, 4, y + 14);
  doc.font('Helvetica-Bold').fontSize(8).fillColor(GREY).text('EMPLOYEE', MARGIN, y, { characterSpacing: 0.4 });
  y = grid(doc, s.employee, 4, y + 14);
  rule(doc, y);
  y += 12;

  const cols = [150, 100, 82, 82, WIDTH - 414];
  const heads = ['Month', 'Taxable pay', 'Provident fund', 'Professional tax', 'Tax deducted'];
  const tableRow = (cells: string[], bold = false, colour = 'black') => {
    let x = MARGIN;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold && colour === GREY ? 8 : 9.5).fillColor(colour);
    cells.forEach((cell, i) => { doc.text(cell, x, y, { width: cols[i]! - 6, align: i === 0 ? 'left' : 'right' }); x += cols[i]!; });
    y += 16;
  };
  tableRow(heads, true, GREY);
  rule(doc, y - 3);
  y += 3;
  for (const m of s.months) tableRow([m.label, inr.format(m.taxable), inr.format(m.pf), inr.format(m.pt), inr.format(m.tds)]);
  const sum = (k: 'taxable' | 'pf' | 'pt' | 'tds') => s.months.reduce((n, m) => n + m[k], 0);
  rule(doc, y - 3);
  y += 3;
  tableRow(['Total from this employer', inr.format(sum('taxable')), inr.format(sum('pf')), inr.format(sum('pt')), inr.format(sum('tds'))], true);
  if (s.previous) {
    tableRow([`Previous employer: ${s.previous.employer}`.slice(0, 40), inr.format(s.previous.income), '', '', inr.format(s.previous.tds)]);
    doc.font('Helvetica').fontSize(7.5).fillColor(GREY).text(s.previous.verified ? 'Previous employer figures were verified by payroll.' : 'Previous employer figures are as you declared them. Payroll has not verified the tax deducted, so it was not counted.', MARGIN, y - 2, { width: WIDTH });
    y = doc.y + 8;
  }
  y += 8;
  if (s.working) {
    doc.font('Helvetica-Bold').fontSize(8).fillColor(GREY).text(`THE YEAR'S TAX, AS WORKED OUT ON THE ${s.working.asOf.toUpperCase()} PAYSLIP`, MARGIN, y, { characterSpacing: 0.4 });
    y += 16;
    const line = (label: string, value: string, bold = false) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).fillColor('black').text(label, MARGIN, y, { width: WIDTH - 130 });
      doc.text(value, MARGIN + WIDTH - 130, y, { width: 130, align: 'right' });
      y += 15;
    };
    line(`Expected income for the year (${s.working.regime === 'OLD' ? 'old' : 'new'} regime)`, inr.format(s.working.income));
    for (const r of s.working.reductions) line(`Less: ${r.label}`, inr.format(r.amount));
    line('Taxable income', inr.format(s.working.taxableIncome), true);
    line('Tax for the year, including cess', inr.format(s.working.taxForYear), true);
    if (s.working.assumedMonths > 0) {
      doc.font('Helvetica').fontSize(7.5).fillColor(GREY).text(`${Math.round(s.working.assumedMonths * 10) / 10} months of this year were paid before these records began. They were assumed paid at the current salary with their share of tax deducted, so the monthly table above does not cover the whole year.`, MARGIN, y + 2, { width: WIDTH });
      y = doc.y + 6;
    }
  }
  doc.font('Helvetica').fontSize(7.5).fillColor(GREY).text(`Generated on ${s.generatedOn} from approved payslips only. Amounts are in rupees. Check the figures against your Form 16 and Form 26AS before filing a return.`, MARGIN, Math.max(y + 8, 770), { width: WIDTH });
  return finish(doc);
}
