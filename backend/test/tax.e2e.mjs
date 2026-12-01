/**
 * End-to-end check of income tax: regimes, declarations, proofs, verification by
 * payroll, a previous employer's figures, and their effect on a payroll run.
 * Needs the API running with freshly seeded demo data, and docker for the
 * database steps. Re-seed afterwards.
 */
import { execFileSync } from 'node:child_process';

const BASE = process.env.API_URL ?? 'http://127.0.0.1:4000/api';
const PASSWORD = process.env.SEED_PASSWORD ?? 'Nexora@2026';
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};
async function login(name) {
  const res = await fetch(`${BASE}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `${name}@halcyon.example`, password: PASSWORD }) });
  if (!res.ok) throw new Error(`login failed for ${name}`);
  const cookie = res.headers.getSetCookie()[0].split(';')[0];
  const parse = async (r) => {
    const text = await r.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = null; }
    return { status: r.status, data, text, type: r.headers.get('content-type') ?? '', message: data?.error?.message ?? '', fields: data?.error?.details?.fields ?? {} };
  };
  const call = async (method, p, body) => parse(await fetch(BASE + p, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }));
  const upload = async (p, bytes, filename, type) => {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type }), filename);
    return parse(await fetch(BASE + p, { method: 'POST', headers: { cookie }, body: form }));
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), put: (p, b) => call('PUT', p, b), upload };
}
const sql = (q) => execFileSync('docker', ['exec', 'nexora-postgres-1', 'psql', '-U', 'nexora', '-d', 'nexora', '-At', '-c', q], { encoding: 'utf8' }).trim();
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

const [payroll, admin, hr, dev, priya, vikram] = await Promise.all(['gaurav.sinha', 'meera.nair', 'ananya.krishnan', 'dev.malhotra', 'priya.raman', 'vikram.desai'].map(login));
const everyone = (await payroll.get('/employees?pageSize=100')).data.items;
const emp = (name) => everyone.find((e) => e.fullName === name);
const T = '/payroll/tax';
const item = (d, label) => d.items.find((i) => i.label === label);
const asInput = (d, over = {}) => ({ regime: d.regime, metro: d.metro, previous: d.previous ? { employer: d.previous.employer, income: d.previous.income, tds: d.previous.tds } : null, items: d.items.map((i) => ({ id: i.id, section: i.section, label: i.label, declared: i.declared })), ...over });

console.log('── My declaration ──');
let mine = (await dev.get(`${T}/me`)).data;
const proofPeriod = mine.proofPeriod;
check('an employee sees their own declaration for the financial year', mine.linked && /^\d{4}-\d{2}$/.test(mine.financialYear) && mine.regime === 'OLD' && mine.items.length === 3 && mine.can.edit && !mine.can.decide);
check('each line shows whether it is declared, waiting or verified', item(mine, 'ELSS mutual fund').status === 'VERIFIED' && item(mine, 'ELSS mutual fund').decidedBy === 'Gaurav Sinha' && item(mine, 'Flat in Indiranagar, 12 months').status === 'PROOF_SUBMITTED' && item(mine, 'Family health insurance').status === 'DECLARED' && !item(mine, 'Family health insurance').hasProof);
check('…and what it counts for today', item(mine, 'ELSS mutual fund').counts === 100000 && item(mine, 'Family health insurance').counts === (proofPeriod ? 0 : 20000));
check('both regimes are estimated side by side', mine.estimate.NEW.taxForYear > 0 && mine.estimate.OLD.taxForYear > 0 && mine.estimate.OLD.reductions.some((r) => r.label.startsWith('House rent')) && mine.estimate.NEW.reductions.length === 1);
check('nothing internal is exposed', !JSON.stringify(mine).includes('proofKey') && !JSON.stringify(mine).includes('org_'));
check('the regime is chosen once', !mine.can.chooseRegime && /already chosen/.test((await dev.put(`${T}/me`, asInput(mine, { regime: 'NEW' }))).fields.regime ?? ''));

let p = (await priya.get(`${T}/me`)).data;
check('someone who has not chosen is on the default regime and may choose', p.regime === 'NEW' && !p.regimeChosen && p.can.chooseRegime && p.items.length === 0);
check('an amount is needed', (await priya.put(`${T}/me`, { regime: 'OLD', items: [{ section: 'C80', label: 'PPF', declared: 0 }] })).status === 400);
check('tax deducted elsewhere cannot exceed the income', (await priya.put(`${T}/me`, { regime: 'OLD', items: [], previous: { employer: 'Acme', income: 1000, tds: 5000 } })).status === 400);
let r = await priya.put(`${T}/me`, { regime: 'OLD', metro: true, items: [{ section: 'C80', label: 'PPF deposit', declared: 50000 }, { section: 'NPS', label: 'NPS tier 1', declared: 80000 }] });
p = r.data;
check('they choose the old regime and declare', r.status === 200 && p.regime === 'OLD' && p.regimeChosen && !p.can.chooseRegime && p.items.length === 2 && p.metro && item(p, 'PPF deposit').status === 'DECLARED');
check('a line over its limit is declared in full but capped in the estimate', item(p, 'NPS tier 1').declared === 80000 && p.estimate.OLD.reductions.find((x) => x.label.includes('80CCD'))?.amount === 50000);

console.log('── Proofs ──');
const ppf = item(p, 'PPF deposit');
check('a file that is not what it claims is refused', (await priya.upload(`${T}/me/items/${ppf.id}/proof`, Buffer.from('hello'), 'proof.pdf', 'application/pdf')).status === 400);
check('only PDFs and photos are accepted', (await priya.upload(`${T}/me/items/${ppf.id}/proof`, Buffer.from('MZ'), 'proof.exe', 'application/octet-stream')).status === 400);
check('a proof cannot be attached to a line that does not exist', (await priya.upload(`${T}/me/items/nope/proof`, PDF, 'proof.pdf', 'application/pdf')).status === 404);
r = await priya.upload(`${T}/me/items/${ppf.id}/proof`, PDF, 'ppf-passbook.pdf', 'application/pdf');
check('a proof is attached and the line waits for payroll', r.status === 200 && item(r.data, 'PPF deposit').status === 'PROOF_SUBMITTED' && item(r.data, 'PPF deposit').proofName === 'ppf-passbook.pdf', `${r.status} ${r.message}`);
check('payroll is told there is something to verify', (await payroll.get('/notifications?unread=true')).data.items.some((n) => n.type === 'TAX_DECLARATION' && /Priya Raman/.test(n.title)));
const priyaId = emp('Priya Raman').id;
const devId = emp('Dev Malhotra').id;
r = await priya.get(`${T}/employees/${priyaId}/items/${ppf.id}/proof`);
check('the owner can open their proof', r.status === 200 && r.type.includes('pdf'));
check('another employee cannot', (await dev.get(`${T}/employees/${priyaId}/items/${ppf.id}/proof`)).status === 404);
check('their manager cannot either', (await vikram.get(`${T}/employees/${devId}/items/demo-elss/proof`)).status === 404 && (await vikram.get(`${T}/employees/${devId}`)).status === 403);
check('payroll can, and the view is recorded', (await payroll.get(`${T}/employees/${priyaId}/items/${ppf.id}/proof`)).status === 200 && Number(sql(`select count(*) from "ActivityLog" where action = 'payroll.tax_proof_viewed'`)) === 1);

console.log('── Payroll verifies ──');
check('an employee cannot list declarations', (await dev.get(`${T}/declarations`)).status === 403);
let list = (await payroll.get(`${T}/declarations`)).data;
const row = (name, l = list) => l.items.find((i) => i.employee.name === name);
check('payroll sees who has something to verify, without amounts', list.canDecide && row('Dev Malhotra').toVerify === 1 && row('Dev Malhotra').withoutProof === 1 && row('Isha Pillai').toVerify === 1 && row('Priya Raman').toVerify === 1 && Object.keys(row('Dev Malhotra')).sort().join() === 'chosen,employee,isSelf,lines,regime,toVerify,withoutProof');
check('people operations can read but not decide', (await hr.get(`${T}/declarations`)).data.canDecide === false && (await hr.post(`${T}/employees/${devId}/items/demo-rent/decide`, { decision: 'VERIFY' })).status === 403);
check('nothing is verified without a proof to check', (await payroll.post(`${T}/employees/${devId}/items/demo-health/decide`, { decision: 'VERIFY' })).status === 409);
check('accepting more than was declared is refused', !!(await payroll.post(`${T}/employees/${devId}/items/demo-rent/decide`, { decision: 'VERIFY', approved: 400000 })).fields.approved);
check('accepting less needs a reason', !!(await payroll.post(`${T}/employees/${devId}/items/demo-rent/decide`, { decision: 'VERIFY', approved: 300000 })).fields.note);
r = await payroll.post(`${T}/employees/${devId}/items/demo-rent/decide`, { decision: 'VERIFY', approved: 300000, note: 'Receipts cover ten months.' });
check('payroll verifies a line for the amount the proof supports', r.status === 200 && item(r.data, 'Flat in Indiranagar, 12 months').status === 'VERIFIED' && item(r.data, 'Flat in Indiranagar, 12 months').approved === 300000 && item(r.data, 'Flat in Indiranagar, 12 months').counts === 300000);
check('the employee is told', (await dev.get('/notifications?unread=true')).data.items.some((n) => n.type === 'TAX_DECLARATION' && /verified/.test(n.title)));
check('rejecting needs a reason', !!(await payroll.post(`${T}/employees/${priyaId}/items/${ppf.id}/decide`, { decision: 'REJECT' })).fields.note);
r = await payroll.post(`${T}/employees/${priyaId}/items/${ppf.id}/decide`, { decision: 'REJECT', note: 'The passbook is for a different year.' });
check('a rejected line counts for nothing', r.status === 200 && item(r.data, 'PPF deposit').status === 'REJECTED' && item(r.data, 'PPF deposit').counts === 0);
mine = (await dev.get(`${T}/me`)).data;
r = await dev.put(`${T}/me`, { ...asInput(mine), items: asInput(mine).items.map((i) => (i.label === 'ELSS mutual fund' ? { ...i, declared: 120000 } : i)) });
check('changing a verified line sends it back for verification', r.status === 200 && item(r.data, 'ELSS mutual fund').status === 'PROOF_SUBMITTED' && item(r.data, 'ELSS mutual fund').approved === null && item(r.data, 'Flat in Indiranagar, 12 months').status === 'VERIFIED');
await payroll.put(`${T}/me`, { regime: 'OLD', items: [{ section: 'C80', label: 'Life insurance', declared: 40000 }] });
const gauravId = emp('Gaurav Sinha').id;
const own = (await payroll.get(`${T}/me`)).data.items[0];
await payroll.upload(`${T}/me/items/${own.id}/proof`, PDF, 'premium.pdf', 'application/pdf');
check('nobody verifies their own declaration', (await payroll.post(`${T}/employees/${gauravId}/items/${own.id}/decide`, { decision: 'VERIFY' })).status === 403 && (await payroll.post(`${T}/employees/${gauravId}/regime`, { regime: 'NEW', reason: 'I changed my mind' })).status === 403);
check('an administrator can decide it instead', (await admin.post(`${T}/employees/${gauravId}/items/${own.id}/decide`, { decision: 'VERIFY' })).status === 200);

console.log('── Effect on payroll ──');
const currentMonth = (await payroll.get('/payroll/runs')).data.currentMonth;
r = await payroll.post('/payroll/runs', { month: currentMonth });
const runId = r.data.id;
const slipOf = async (run, name) => (await payroll.get(`/payroll/payslips/${run.payslips.find((x) => x.employee.name === name).id}`)).data;
let devSlip = await slipOf(r.data, 'Dev Malhotra');
const reduction = (slip, label) => slip.tax.reductions.find((x) => x.label.startsWith(label))?.amount ?? 0;
check('a payslip shows how its tax was worked out', devSlip.tax?.regime === 'OLD' && devSlip.tax.income > 0 && devSlip.tax.monthsLeft >= 1 && devSlip.tax.taxForYear > 0);
check('verified amounts and provident fund are taken off under the old regime', reduction(devSlip, 'House rent') > 0 && reduction(devSlip, 'Section 80C') >= (proofPeriod ? 0 : 120000) && reduction(devSlip, 'Standard deduction') === 50000);
const aditi = await slipOf(r.data, 'Aditi Rao');
const tds = (slip) => slip.deductions.find((d) => d.code === 'TDS')?.amount ?? 0;
check('a steady salary pays about a twelfth of the year\'s tax', aditi.tax.regime === 'NEW' && Math.abs(tds(aditi) - aditi.tax.taxForYear / 12) < aditi.tax.taxForYear * 0.02, `${tds(aditi)} vs ${aditi.tax.taxForYear / 12}`);
const ishaBefore = await slipOf(r.data, 'Isha Pillai');
check('income from a previous employer counts at once, its tax only when verified', ishaBefore.tax.income > 380000 + 95000 * 2);
check('verifying it twice is refused', (await payroll.post(`${T}/employees/${emp('Isha Pillai').id}/previous/verify`)).status === 200 && (await payroll.post(`${T}/employees/${emp('Isha Pillai').id}/previous/verify`)).status === 409);
check('a regime change by payroll needs a reason', !!(await payroll.post(`${T}/employees/${devId}/regime`, { regime: 'NEW', reason: '' })).fields.reason);
r = await payroll.post(`${T}/employees/${devId}/regime`, { regime: 'NEW', reason: 'Written request from Dev.' });
check('payroll changes the regime on request, and the employee is told', r.status === 200 && r.data.regime === 'NEW' && (await dev.get('/notifications?unread=true')).data.items.some((n) => /regime was set to the new regime/.test(n.title)));
let run = (await payroll.post(`/payroll/runs/${runId}/recalculate`)).data;
const ishaAfter = await slipOf(run, 'Isha Pillai');
check('the verified tax from the previous employer is credited', Math.abs(ishaAfter.tax.alreadyDeducted - ishaBefore.tax.alreadyDeducted - 9000) < 0.01, `${ishaAfter.tax.alreadyDeducted} vs ${ishaBefore.tax.alreadyDeducted}`);
const devNew = await slipOf(run, 'Dev Malhotra');
check('the next calculation uses the new regime', devNew.tax.regime === 'NEW' && devNew.tax.reductions.length === 1 && tds(devNew) !== tds(devSlip));

console.log('── The proof period ──');
const settings = (await admin.get('/payroll/settings')).data;
check('payroll cannot change the tax rules', (await payroll.put('/payroll/settings', settings)).status === 403);
r = await admin.put('/payroll/settings', { ...settings, proofsFromMonth: Number(currentMonth.slice(5)) });
check('an administrator sets when proofs become necessary', r.status === 200 && r.data.proofsFromMonth === Number(currentMonth.slice(5)));
p = (await priya.get(`${T}/me`)).data;
check('from then on, an unverified line counts for nothing', p.proofPeriod && item(p, 'NPS tier 1').counts === 0 && p.estimate.OLD.reductions.some((x) => x.label.includes('80CCD')));
run = (await payroll.post(`/payroll/runs/${runId}/recalculate`)).data;
const priyaSlip = await slipOf(run, 'Priya Raman');
check('…in payroll too, and the payslip is flagged', priyaSlip.tax.regime === 'OLD' && !priyaSlip.tax.reductions.some((x) => x.label.includes('80CCD')) && run.payslips.find((x) => x.employee.name === 'Priya Raman').flags.includes('PROOFS_PENDING'));
check('tax activity is audited without amounts and off the profile feeds', Number(sql(`select count(*) from "ActivityLog" where action like 'payroll.tax_%' and "employeeId" is null`)) >= 8 && Number(sql(`select count(*) from "ActivityLog" where action like 'payroll.tax_%' and (summary ~ '[0-9]{4,}' or "employeeId" is not null)`)) === 0);
check('declarations are stored encrypted', Number(sql(`select count(*) from "TaxDeclaration" where "dataEncrypted" like '%PPF%' or "dataEncrypted" like '%Indiranagar%'`)) === 0);

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
