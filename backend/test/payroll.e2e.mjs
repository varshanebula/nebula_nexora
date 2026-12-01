/**
 * End-to-end check of payroll: who can see what, salaries, the run lifecycle
 * with two-person approval, payslips, adjustments, loans and what is stored.
 * Needs the API running with freshly seeded demo data. Re-seed afterwards.
 */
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

const payroll = await login('gaurav.sinha'); // PAYROLL: prepares
const admin = await login('meera.nair'); // ADMIN: approves
const hr = await login('ananya.krishnan'); // HR: may look, not change
const vikram = await login('vikram.desai'); // a manager
const dev = await login('dev.malhotra'); // an employee
const emp = async (q) => (await hr.get(`/employees?q=${encodeURIComponent(q)}`)).data.items[0];
const [devEmp, gaurav, isha, rahul, harsh, mira] = await Promise.all(['Dev Malhotra', 'Gaurav Sinha', 'Isha Pillai', 'Rahul Bose', 'Harsh Vardhan', 'Mira Thomas'].map(emp));

console.log('── Who can see what ──');
check('the payroll role is granted exactly what it needs', (await payroll.get('/auth/me')).data.user.permissions.sort().join() === 'employees:view_all,expenses:manage,helpdesk:agent,payroll:prepare,payroll:view');
check('employees and managers cannot open payroll', [await dev.get('/payroll/runs'), await vikram.get('/payroll/runs'), await vikram.get('/payroll/salaries'), await dev.get('/payroll/adjustments'), await vikram.get('/payroll/loans'), await dev.get('/payroll/settings')].every((r) => r.status === 403));
check('a manager cannot see a report\'s salary', (await vikram.get(`/payroll/salaries/${devEmp.id}`)).status === 404);
check('people operations can look but not change', (await hr.get('/payroll/salaries')).status === 200 && (await hr.post(`/payroll/salaries/${devEmp.id}`, {})).status === 403 && (await hr.post('/payroll/runs', { month: '2026-01' })).status === 403);
const miraDetails = (await payroll.get(`/employees/${mira.id}/details`)).data;
check('the payroll role sees only whether identity details are verified, never the values', miraDetails.items.every((i) => i.masked === null) && (await payroll.post(`/details/${miraDetails.items[0].id}/reveal`)).status === 403);
let me = (await dev.get('/payroll/me')).data;
check('an employee sees their own salary breakdown and released payslips', me.linked && me.salary.monthlyGross === 300000 && me.salary.components.basic === 120000 && me.payslips.length === 1 && me.payslips[0].paid);
check('…and can open their own salary record but not change it', (await dev.get(`/payroll/salaries/${devEmp.id}`)).data.canChange === false);

console.log('── Salaries ──');
let list = (await payroll.get('/payroll/salaries')).data;
check('payroll sees everyone\'s current salary, including joiners', list.items.length === 25 && list.items.every((i) => i.monthlyGross > 0) && list.canPrepare);
let r = await payroll.post('/payroll/salaries/preview', { monthlyGross: 20000 });
check('a salary can be previewed with its deductions before saving', r.data.components.basic === 8000 && r.data.deductions.some((d) => d.code === 'ESI' && d.amount === 150) && r.data.net === 20000 - 960 - 150);
check('nobody sets their own salary', (await payroll.post(`/payroll/salaries/${gaurav.id}`, { monthlyGross: 900000, effectiveFrom: '2027-01-01', reason: 'I deserve it' })).status === 403);
check('a change needs a reason', !!(await payroll.post(`/payroll/salaries/${isha.id}`, { monthlyGross: 105000, effectiveFrom: '2027-01-01', reason: '' })).fields.reason);
const lastMonth = (await payroll.get('/payroll/runs')).data.items[0].month;
check('a salary cannot be changed for a month already approved', /already approved/.test((await payroll.post(`/payroll/salaries/${isha.id}`, { monthlyGross: 105000, effectiveFrom: `${lastMonth}-15`, reason: 'Backdated raise' })).fields.effectiveFrom ?? ''));
const currentMonth = (await payroll.get('/payroll/runs')).data.currentMonth;
r = await payroll.post(`/payroll/salaries/${isha.id}`, { monthlyGross: 105000, effectiveFrom: `${currentMonth}-01`, reason: 'Probation confirmed' });
check('a raise is recorded as a new entry, keeping the old one', r.status === 200 && r.data.current.monthlyGross === 105000 && r.data.history.length === 2 && r.data.history[0].by === 'Gaurav Sinha' && r.data.history[1].monthlyGross === 95000);

console.log('── Adjustments and loans ──');
check('nobody adds a bonus for themselves', (await payroll.post('/payroll/adjustments', { employeeId: gaurav.id, month: currentMonth, isEarning: true, label: 'Bonus', amount: 50000 })).status === 403);
check('an adjustment cannot be added to an approved month', /already approved/.test((await payroll.post('/payroll/adjustments', { employeeId: devEmp.id, month: lastMonth, isEarning: true, label: 'Late bonus', amount: 1000 })).fields.month ?? ''));
r = await payroll.post('/payroll/adjustments', { employeeId: devEmp.id, month: currentMonth, isEarning: false, label: 'Notice shortfall', amount: 20000, note: 'Five days short.' });
check('a one-off deduction is added', r.status === 201 && r.data.some((a) => a.label === 'Notice shortfall' && a.amount === 20000 && a.status === 'OPEN'));
const tmp = (await payroll.post('/payroll/adjustments', { employeeId: devEmp.id, month: currentMonth, isEarning: true, label: 'Mistake', amount: 999 })).data.find((a) => a.label === 'Mistake');
check('an open adjustment can be cancelled', (await payroll.post(`/payroll/adjustments/${tmp.id}/cancel`)).data.find((a) => a.id === tmp.id).status === 'CANCELLED');
check('a repayment cannot exceed the loan', !!(await payroll.post('/payroll/loans', { employeeId: harsh.id, label: 'Advance', principal: 5000, emi: 6000, startMonth: currentMonth })).fields.emi);
r = await payroll.post('/payroll/loans', { employeeId: harsh.id, label: 'Salary advance', principal: 6000, emi: 4000, startMonth: currentMonth });
check('a loan is recorded', r.status === 201 && r.data.some((l) => l.label === 'Salary advance' && l.outstanding === 6000));
const rahulLoan = r.data.find((l) => l.employee.name === 'Rahul Bose');
check('last month\'s approved run already reduced the earlier loan', rahulLoan.outstanding === 50000 && rahulLoan.repaid === 10000);

console.log('── Calculating a run ──');
check('a future month is refused', !!(await payroll.post('/payroll/runs', { month: '2099-01' })).fields.month);
check('a second run for the same month is refused', /already a payroll run/.test((await payroll.post('/payroll/runs', { month: lastMonth })).fields.month ?? ''));
r = await payroll.post('/payroll/runs', { month: currentMonth });
check('payroll calculates the month as a draft', r.status === 201 && r.data.status === 'DRAFT' && r.data.headcount === 20 && r.data.can.submit && !r.data.can.decide);
const runId = r.data.id;
const slip = (name, run = r.data) => run.payslips.find((p) => p.employee.name === name);
check('the raise, the bonus and the deductions are in the figures', slip('Isha Pillai').gross > 105000 * 0.9 + 15000 - 1 && slip('Dev Malhotra').deductions > 20000 && slip('Rahul Bose').deductions > 10000);
// Seeded attendance and leave sit in the days before today, so early in a month they are in last month's run.
const seededRun = (await payroll.get(`/payroll/runs/${(await payroll.get('/payroll/runs')).data.items.find((x) => x.month === lastMonth).id}`)).data;
const either = (name, test) => [r.data, seededRun].some((run) => { const p = slip(name, run); return !!p && test(p); });
check('unpaid days reduce pay', either('Rahul Bose', (p) => p.lopDays >= 1 && p.gross < 140000));
check('things to review are flagged', slip('Harsh Vardhan').flags.includes('NO_BANK_DETAILS') && either('Harsh Vardhan', (p) => p.flags.includes('MISSING_CLOCK_OUT')) && ['Tenzin Dorji', 'Harsh Vardhan'].some((n) => slip(n).flags.includes('NET_CHANGE')));
check('nothing is released or applied while it is a draft', (await dev.get('/payroll/me')).data.payslips.length === 1 && (await payroll.get('/payroll/loans')).data.find((l) => l.label === 'Salary advance').outstanding === 6000);
check('an employee cannot open an unreleased payslip of their own', (await dev.get(`/payroll/payslips/${slip('Dev Malhotra').id}`)).status === 404);
const before = slip('Dev Malhotra').net;
await payroll.post('/payroll/adjustments', { employeeId: devEmp.id, month: currentMonth, isEarning: true, label: 'Spot award', amount: 5000 });
r = await payroll.post(`/payroll/runs/${runId}/recalculate`);
check('a draft can be recalculated after a change', r.status === 200 && slip('Dev Malhotra').net > before + 3000 && slip('Dev Malhotra').net < before + 5000 /* the award is taxed */,`${before} → ${slip('Dev Malhotra').net}`);

console.log('── Two-person approval ──');
check('an approver cannot approve a draft', (await admin.post(`/payroll/runs/${runId}/decide`, { decision: 'APPROVE' })).status === 409);
r = await payroll.post(`/payroll/runs/${runId}/submit`);
check('payroll submits the run', r.data.status === 'SUBMITTED' && r.data.can.preparedByYou && !r.data.can.recalculate);
check('a submitted run cannot be recalculated or discarded', (await payroll.post(`/payroll/runs/${runId}/recalculate`)).status === 409 && (await payroll.del(`/payroll/runs/${runId}`)).status === 409);
check('the payroll role cannot approve', (await payroll.post(`/payroll/runs/${runId}/decide`, { decision: 'APPROVE' })).status === 403);
check('people operations cannot approve', (await hr.post(`/payroll/runs/${runId}/decide`, { decision: 'APPROVE' })).status === 403);
check('the approver is notified', (await admin.get('/notifications?unread=true')).data.items.some((n) => n.type === 'PAYROLL_APPROVAL'));
check('sending it back needs a reason', !!(await admin.post(`/payroll/runs/${runId}/decide`, { decision: 'REJECT' })).fields.note);
r = await admin.post(`/payroll/runs/${runId}/decide`, { decision: 'REJECT', note: 'Check Dev\'s notice shortfall.' });
check('the approver sends it back', r.data.status === 'DRAFT' && r.data.decisionNote.includes('notice shortfall'));
// An administrator who prepares a run cannot be the one to approve it either.
await admin.post(`/payroll/runs/${runId}/recalculate`);
await admin.post(`/payroll/runs/${runId}/submit`);
r = await admin.post(`/payroll/runs/${runId}/decide`, { decision: 'APPROVE' });
check('whoever submitted a run cannot approve it, even an administrator', r.status === 403 && /someone else must approve/.test(r.message));
check('a submitted run can be withdrawn so it is never stuck', (await admin.post(`/payroll/runs/${runId}/withdraw`)).data.status === 'DRAFT');
await payroll.post(`/payroll/runs/${runId}/recalculate`);
await payroll.post(`/payroll/runs/${runId}/submit`);
r = await admin.post(`/payroll/runs/${runId}/decide`, { decision: 'APPROVE' });
check('a different person approves', r.status === 200 && r.data.status === 'APPROVED' && r.data.preparedBy === 'Gaurav Sinha' && r.data.approvedBy === 'Meera Nair');
const approved = r.data;
check('an approved run is locked', (await admin.post(`/payroll/runs/${runId}/decide`, { decision: 'REJECT', note: 'Changed my mind' })).status === 409 && (await payroll.post(`/payroll/runs/${runId}/recalculate`)).status === 409 && (await payroll.post(`/payroll/runs/${runId}/withdraw`)).status === 409 && (await payroll.del(`/payroll/runs/${runId}`)).status === 409);

console.log('── What approval does ──');
me = (await dev.get('/payroll/me')).data;
check('payslips are released to employees, who are told', me.payslips.length === 2 && me.payslips[0].month === currentMonth && !me.payslips[0].paid && (await dev.get('/notifications?unread=true')).data.items.some((n) => n.type === 'PAYSLIP_AVAILABLE'));
const loans = (await payroll.get('/payroll/loans')).data;
check('loans are reduced by what was deducted', loans.find((l) => l.label === 'Salary advance').outstanding === 2000 && loans.find((l) => l.employee.name === 'Rahul Bose').outstanding === 40000);
const adjustments = (await payroll.get('/payroll/adjustments')).data;
check('adjustments for the month are used up; cancelled ones are not', adjustments.filter((a) => a.month === currentMonth && a.status === 'APPLIED').length === 5 && adjustments.some((a) => a.label.startsWith('Expense:') && a.status === 'APPLIED') && adjustments.find((a) => a.label === 'Mistake').status === 'CANCELLED');
check('a used adjustment cannot be cancelled', (await payroll.post(`/payroll/adjustments/${adjustments.find((a) => a.label === 'Spot award').id}/cancel`)).status === 409);
check('salaries can no longer be changed inside that month', /already approved/.test((await payroll.post(`/payroll/salaries/${isha.id}`, { monthlyGross: 99000, effectiveFrom: `${currentMonth}-10`, reason: 'Too late' })).fields.effectiveFrom ?? ''));

console.log('── Payslips ──');
const mine = (await dev.get(`/payroll/payslips/${me.payslips[0].id}`)).data;
const cents = (n) => Math.round(n * 100);
check('a payslip adds up', cents(mine.earnings.reduce((n, l) => n + l.amount, 0)) === cents(mine.gross) && cents(mine.deductions.reduce((n, l) => n + l.amount, 0)) === cents(mine.totalDeductions) && cents(mine.gross - mine.totalDeductions) === cents(mine.net));
check('it shows the one-off items and the employer contributions separately', mine.earnings.some((l) => l.label === 'Spot award') && mine.deductions.some((l) => l.label === 'Notice shortfall') && mine.employer.some((l) => l.code === 'PF_ER') && mine.employee.code.startsWith('HD-'));
const ishaSlip = approved.payslips.find((p) => p.employee.name === 'Isha Pillai').id;
check('nobody else\'s payslip can be opened without payroll access', (await dev.get(`/payroll/payslips/${ishaSlip}`)).status === 404 && (await vikram.get(`/payroll/payslips/${ishaSlip}`)).status === 404 && (await hr.get(`/payroll/payslips/${ishaSlip}`)).status === 200);

console.log('── Recording payment ──');
check('recording payment needs a reference', !!(await payroll.post(`/payroll/runs/${runId}/paid`, { reference: '' })).fields.reference);
check('only payroll records payment', (await hr.post(`/payroll/runs/${runId}/paid`, { reference: 'X-123' })).status === 403);
r = await payroll.post(`/payroll/runs/${runId}/paid`, { reference: 'HDFC-BULK-7781' });
check('payroll records that the transfer was made', r.data.status === 'PAID' && r.data.paymentReference === 'HDFC-BULK-7781' && r.data.paidBy === 'Gaurav Sinha');
check('it cannot be recorded twice', (await payroll.post(`/payroll/runs/${runId}/paid`, { reference: 'AGAIN-1' })).status === 409);

console.log('── Rates ──');
const settings = (await payroll.get('/payroll/settings')).data;
check('only an approver changes the rates', (await payroll.put('/payroll/settings', settings)).status === 403);
check('a split that exceeds the gross is refused', (await admin.put('/payroll/settings', { ...settings, basicPercent: 80, hraPercentOfBasic: 50 })).status === 400);
r = await admin.put('/payroll/settings', { ...settings, pf: { ...settings.pf, employeeRate: 10 } });
check('the rates can be changed', r.status === 200 && r.data.pf.employeeRate === 10 && (await payroll.post('/payroll/salaries/preview', { monthlyGross: 100000 })).data.deductions.find((d) => d.code === 'PF').amount === 1500);
await admin.put('/payroll/settings', settings);

console.log('── What is stored ──');
const { execFileSync } = await import('node:child_process');
const sql = (q) => execFileSync('docker', ['exec', 'nexora-postgres-1', 'psql', '-U', 'nexora', '-d', 'nexora', '-At', '-c', q], { encoding: 'utf8' }).trim();
try {
  const enc = sql(`select count(*) filter (where "dataEncrypted" like 'v1.%'), count(*) from (select "dataEncrypted" from "SalaryStructure" union all select "dataEncrypted" from "Payslip" union all select "dataEncrypted" from "PayAdjustment" union all select "dataEncrypted" from "Loan") t`).split('|');
  check('every salary, payslip, adjustment and loan amount is encrypted at rest', enc[0] === enc[1] && Number(enc[1]) > 60, enc.join(' of '));
  check('no amount is readable in those tables', sql(`select count(*) from "SalaryStructure" where "dataEncrypted" like '%300000%' or "dataEncrypted" like '%monthlyGross%'`) === '0');
  const logs = sql(`select count(*), count("employeeId"), count(*) filter (where summary ~ '[0-9]{4,}' and summary !~ '20[0-9]{2}') from "ActivityLog" where action like 'payroll.%'`).split('|');
  check('payroll is audited, without amounts and outside employee activity feeds', Number(logs[0]) > 20 && logs[1] === '0' && logs[2] === '0', logs.join(' / '));
  check('viewing someone else\'s payslip or salary is recorded', Number(sql(`select count(*) from "ActivityLog" where action in ('payroll.payslip_viewed', 'payroll.salary_viewed')`)) >= 1);
} catch (err) {
  console.log(`SKIP  database checks (${String(err.message).split('\n')[0]})`);
}
const feed = (await hr.get(`/employees/${devEmp.id}`)).text + (await hr.get('/dashboard')).text;
check('payroll activity does not appear on profiles or the dashboard', !/payroll\.|payslip|salary/i.test(feed));

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
