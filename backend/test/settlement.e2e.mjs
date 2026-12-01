/**
 * End-to-end check of full-and-final settlement: who can do what, the figures,
 * two-person approval, what approval changes, the offboarding gate, and the
 * guard against paying the final month twice.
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
  const call = async (method, p, body) => {
    const r = await fetch(BASE + p, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = null; }
    return { status: r.status, data, text, message: data?.error?.message ?? '', fields: data?.error?.details?.fields ?? {} };
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), put: (p, b) => call('PUT', p, b), del: (p) => call('DELETE', p) };
}
const sql = (q) => execFileSync('docker', ['exec', 'nexora-postgres-1', 'psql', '-U', 'nexora', '-d', 'nexora', '-At', '-c', q], { encoding: 'utf8' }).trim();
const cents = (n) => Math.round(n * 100);

const payroll = await login('gaurav.sinha');
const admin = await login('meera.nair');
const hr = await login('ananya.krishnan');
const vikram = await login('vikram.desai');
const dev = await login('dev.malhotra'); // leaves in 9 days
const emp = async (q) => (await hr.get(`/employees?q=${encodeURIComponent(q)}`)).data.items[0];
const [devEmp, isha, manish] = await Promise.all(['Dev Malhotra', 'Isha Pillai', 'Manish Tiwari'].map(emp));
const currentMonth = (await payroll.get('/payroll/runs')).data.currentMonth;

console.log('── Who can do what ──');
check('employees and managers cannot open settlements', (await dev.get('/payroll/settlements')).status === 403 && (await vikram.get('/payroll/settlements')).status === 403);
check('people operations can look but not prepare', (await hr.get('/payroll/settlements')).status === 200 && (await hr.post('/payroll/settlements', { employeeId: devEmp.id })).status === 403);
let list = (await payroll.get('/payroll/settlements')).data;
const row = (name) => list.items.find((i) => i.employee.name === name);
check('payroll sees everyone who is leaving and where their settlement stands', list.canPrepare && row('Dev Malhotra').settlement === null && row('Zoya Fernandes').settlement.status === 'DRAFT');
const zoya = (await payroll.get(`/payroll/settlements/${row('Zoya Fernandes').settlement.id}`)).data;
check('notice not served is recovered at a day\'s gross pay', zoya.deductions.find((d) => d.code === 'NOTICE').amount === cents(200000 / 30 * 2) / 100 && zoya.inputs.note.includes('Notice waived'));
check('someone with no last working day cannot be settled', (await payroll.post('/payroll/settlements', { employeeId: isha.id })).status === 409);

console.log('── Calculating ──');
const elBefore = (await dev.get('/leave/me')).data.balances.find((b) => b.code === 'EL');
let r = await payroll.post('/payroll/settlements', { employeeId: devEmp.id });
check('payroll starts a settlement', r.status === 201 && r.data.status === 'DRAFT' && r.data.can.edit && !r.data.can.decide);
const id = r.data.id;
let s = r.data;
check('it pays the final month up to the last day', s.salary.payableDays === Number(s.lastWorkingDay.slice(8, 10)) && s.salaryMonth === s.lastWorkingDay.slice(0, 7) && s.earnings.some((l) => l.code === 'BASIC'));
check('unused earned leave is paid out, including what accrues by the last day', s.encashed.length === 1 && s.encashed[0].days === 18 && s.earnings.find((l) => l.code === 'ENCASH').amount === 72000);
check('gratuity is not paid under five years of service', s.gratuityYears === null && !s.earnings.some((l) => l.code === 'GRATUITY'));
check('things to check are flagged: before the last day, assets still held', s.flags.includes('BEFORE_LAST_DAY') && s.flags.includes('ASSETS_NOT_RETURNED') && s.assetsHeld.length === 3);
check('the figures add up', cents(s.earnings.reduce((n, l) => n + l.amount, 0)) === cents(s.gross) && cents(s.gross - s.totalDeductions) === cents(s.net));
const elAfter = (await dev.get('/leave/me')).data.balances.find((b) => b.code === 'EL');
check('calculating changes nothing else: the leave balance is untouched', elAfter.granted === elBefore.granted && elAfter.balance === elBefore.balance);
check('a second settlement for the same person is refused', (await payroll.post('/payroll/settlements', { employeeId: devEmp.id })).status === 409);
await payroll.post('/payroll/loans', { employeeId: devEmp.id, label: 'Festival advance', principal: 30000, emi: 10000, startMonth: currentMonth });
check('inputs are validated', (await payroll.put(`/payroll/settlements/${id}`, { noticeShortfallDays: 2.3 })).status === 400);
r = await payroll.put(`/payroll/settlements/${id}`, { noticeShortfallDays: 3, otherEarnings: [{ label: 'Retention bonus due', amount: 10000 }], otherDeductions: [{ label: 'Security key not returned', amount: 4500 }], note: 'Agreed with Vikram.' });
s = r.data;
const amount = (code, label) => [...s.earnings, ...s.deductions].find((l) => l.code === code && (!label || l.label.includes(label)))?.amount;
check('manual items, notice and the whole loan balance are included', r.status === 200 && amount('NOTICE') === 30000 && amount('LOAN') === 30000 && amount('OTHER', 'Retention') === 10000 && amount('OTHER', 'Security key') === 4500 && cents(s.gross - s.totalDeductions) === cents(s.net));
check('the employee cannot see a settlement that is not approved', (await dev.get('/payroll/settlements/mine')).data === null && (await dev.get(`/payroll/settlements/${id}`)).status === 403);

console.log('── The offboarding gate ──');
const devCase = (await hr.get('/transitions?type=OFFBOARDING&q=Dev')).data.items[0];
check('case handlers see only how far the settlement has got', JSON.stringify((await hr.get(`/payroll/settlements/status/${devEmp.id}`)).data) === JSON.stringify({ status: 'DRAFT', id }) && (await vikram.get(`/payroll/settlements/status/${devEmp.id}`)).status === 403);
r = await hr.post(`/transitions/${devCase.id}/tasks`, { title: 'Confirm full-and-final settlement', ownerRole: 'HR', dueDate: s.lastWorkingDay.slice(0, 10), isCritical: true, gate: 'SETTLEMENT_APPROVED' });
const gated = r.data?.tasks?.find?.((t) => t.title === 'Confirm full-and-final settlement') ?? r.data;
const taskId = gated?.id ?? (await hr.get(`/transitions/${devCase.id}`)).data.tasks.find((t) => t.title === 'Confirm full-and-final settlement').id;
check('a task can be tied to the settlement', r.status === 201 && !!taskId, r.message);
r = await hr.post(`/tasks/${taskId}/status`, { action: 'complete' });
check('that task cannot be completed before the settlement is approved', r.status === 409 && /not been approved/.test(r.message), r.message);

console.log('── Two-person approval ──');
check('payroll cannot approve', (await payroll.post(`/payroll/settlements/${id}/decide`, { decision: 'APPROVE' })).status === 403);
check('a draft cannot be approved', (await admin.post(`/payroll/settlements/${id}/decide`, { decision: 'APPROVE' })).status === 409);
await admin.post(`/payroll/settlements/${id}/recalculate`);
await admin.post(`/payroll/settlements/${id}/submit`);
r = await admin.post(`/payroll/settlements/${id}/decide`, { decision: 'APPROVE' });
check('whoever submitted it cannot approve it, even an administrator', r.status === 403 && /someone else must approve/.test(r.message));
check('it can be withdrawn so it is never stuck', (await admin.post(`/payroll/settlements/${id}/withdraw`)).data.status === 'DRAFT');
r = await payroll.post(`/payroll/settlements/${id}/submit`);
check('payroll submits it', r.data.status === 'SUBMITTED' && r.data.can.preparedByYou);
check('a submitted settlement cannot be changed or discarded', (await payroll.put(`/payroll/settlements/${id}`, { noticeShortfallDays: 0 })).status === 409 && (await payroll.del(`/payroll/settlements/${id}`)).status === 409);
check('sending it back needs a reason', !!(await admin.post(`/payroll/settlements/${id}/decide`, { decision: 'REJECT' })).fields.note);
r = await admin.post(`/payroll/settlements/${id}/decide`, { decision: 'REJECT', note: 'Notice was waived: recover two days, not three.' });
check('the approver sends it back', r.data.status === 'DRAFT' && r.data.decisionNote.includes('two days'));
s = (await payroll.put(`/payroll/settlements/${id}`, { ...s.inputs, noticeShortfallDays: 2 })).data;
await payroll.post(`/payroll/settlements/${id}/submit`);
r = await admin.post(`/payroll/settlements/${id}/decide`, { decision: 'APPROVE' });
check('a different person approves', r.status === 200 && r.data.status === 'APPROVED' && r.data.preparedBy === 'Gaurav Sinha' && r.data.approvedBy === 'Meera Nair', r.message);

console.log('── What approval does ──');
check('the loan is cleared', (await payroll.get('/payroll/loans')).data.find((l) => l.label === 'Festival advance').outstanding === 0);
const elSettled = (await dev.get('/leave/me')).data.balances.find((b) => b.code === 'EL');
check('the leave that was paid out is taken off the balance, leaving zero', elSettled.balance === 0, `balance ${elSettled.balance}`);
const mine = (await dev.get('/payroll/settlements/mine')).data;
check('the employee can now see it, without internal review details', mine?.status === 'APPROVED' && cents(mine.net) === cents(s.net) && !('flags' in mine) && !('can' in mine) && (await dev.get('/notifications?unread=true')).data.items.some((n) => n.title.includes('full-and-final')));
check('the gated offboarding task can now be completed', (await hr.post(`/tasks/${taskId}/status`, { action: 'complete' })).status === 200);
check('an approved settlement is locked', (await payroll.put(`/payroll/settlements/${id}`, { noticeShortfallDays: 0 })).status === 409 && (await payroll.post(`/payroll/settlements/${id}/withdraw`)).status === 409 && (await admin.post(`/payroll/settlements/${id}/decide`, { decision: 'REJECT', note: 'Too late' })).status === 409);
check('recording payment needs a reference', !!(await payroll.post(`/payroll/settlements/${id}/paid`, { reference: '' })).fields.reference);
r = await payroll.post(`/payroll/settlements/${id}/paid`, { reference: 'NEFT-FNF-4471' });
check('payroll records the payment', r.data.status === 'PAID' && r.data.paymentReference === 'NEFT-FNF-4471' && (await payroll.post(`/payroll/settlements/${id}/paid`, { reference: 'AGAIN-1' })).status === 409);

console.log('── Never paying the final month twice ──');
// Give someone a last working day in the current month, which no payroll run has paid yet.
sql(`update "Employee" set "lastWorkingDay" = current_date, status = 'ON_NOTICE' where id = '${manish.id}'`);
const run = (await payroll.post('/payroll/runs', { month: currentMonth })).data;
check('before a settlement exists, the monthly run includes the leaver', run.payslips.some((p) => p.employee.name === 'Manish Tiwari'));
const m = (await payroll.post('/payroll/settlements', { employeeId: manish.id })).data;
check('their settlement pays the current month', m.salaryMonth === currentMonth && m.salary.payableDays > 0);
await payroll.post(`/payroll/settlements/${m.id}/submit`);
r = await payroll.post(`/payroll/runs/${run.id}/submit`);
check('the run, calculated earlier, can no longer be submitted as it is', r.status === 409 && /Recalculate/.test(r.message), r.message);
r = await payroll.post(`/payroll/runs/${run.id}/recalculate`);
check('recalculating leaves them out, saying why', !r.data.payslips.some((p) => p.employee.name === 'Manish Tiwari') && r.data.skipped.some((x) => x.name === 'Manish Tiwari' && /settlement/.test(x.reason)) && r.data.headcount === run.headcount - 1);
await payroll.post(`/payroll/settlements/${m.id}/withdraw`);
await payroll.post(`/payroll/runs/${run.id}/recalculate`);
await payroll.post(`/payroll/runs/${run.id}/submit`);
r = await payroll.post(`/payroll/settlements/${m.id}/submit`);
check('while a run including them awaits approval, their settlement cannot be submitted', r.status === 409 && /waiting for approval/.test(r.message), r.message);
await admin.post(`/payroll/runs/${run.id}/decide`, { decision: 'APPROVE' });
r = await payroll.post(`/payroll/settlements/${m.id}/submit`);
check('once the run has paid them, the stale settlement is refused', r.status === 409 && /already paid/.test(r.message), r.message);
r = await payroll.post(`/payroll/settlements/${m.id}/recalculate`);
check('recalculated, it no longer includes that month\'s salary', r.data.salary === null && r.data.salaryMonth === null && r.data.flags.includes('NO_SALARY_MONTH') && !r.data.earnings.some((l) => l.code === 'BASIC'));

console.log('── What is stored ──');
const enc = sql(`select count(*) filter (where "dataEncrypted" like 'v1.%'), count(*) from "FinalSettlement"`).split('|');
check('settlements are encrypted at rest', enc[0] === enc[1] && Number(enc[1]) === 3, enc.join(' of '));
const logs = sql(`select count(*), count("employeeId"), count(*) filter (where summary ~ '[0-9]{4,}') from "ActivityLog" where action like 'payroll.settlement%'`).split('|');
check('they are audited without amounts and outside activity feeds', Number(logs[0]) > 10 && logs[1] === '0' && logs[2] === '0', logs.join(' / '));

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
