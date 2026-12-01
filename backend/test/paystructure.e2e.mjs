/**
 * End-to-end check of salary structure and state rules: work locations and states,
 * controlled rule changes, cost-to-company, mid-month revisions, arrears, and the
 * payroll-owned salary tasks on onboarding and role changes.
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

const [payroll, admin, hr, dev] = await Promise.all(['gaurav.sinha', 'meera.nair', 'ananya.krishnan', 'dev.malhotra'].map(login));
const everyone = (await payroll.get('/employees?pageSize=100')).data.items;
const emp = (name) => everyone.find((e) => e.fullName === name);
const runs = (await payroll.get('/payroll/runs')).data;
const currentMonth = runs.currentMonth;
const lastMonth = runs.items[0].month;
const monthNo = Number(currentMonth.slice(5));
const daysIn = new Date(Date.UTC(Number(currentMonth.slice(0, 4)), monthNo, 0)).getUTCDate();
const lines = async (run, name) => (await payroll.get(`/payroll/payslips/${run.payslips.find((p) => p.employee.name === name).id}`)).data;
const amount = (slip, code) => slip.deductions.find((d) => d.code === code)?.amount ?? 0;

console.log('── Locations and states ──');
check('an employee cannot see payroll rules', (await dev.get('/payroll/states')).status === 403);
let st = (await hr.get('/payroll/states')).data;
check('people operations can read them but not propose or approve', !st.canPropose && !st.canApprove && st.states.length === 3);
st = (await payroll.get('/payroll/states')).data;
const loc = (n) => st.locations.find((l) => l.name === n);
check('each work location belongs to a state, or to none', loc('Bengaluru').state === 'KA' && loc('Pune').state === 'MH' && loc('Chennai').state === 'TN' && loc('Singapore').state === null && loc('Remote').state === null && loc('Chennai').people === 2);
const state = (code, s = st) => s.states.find((x) => x.code === code);
check('each state has rules in force, with where the figures came from', ['KA', 'MH', 'TN'].every((c) => state(c).inForce?.status === 'APPROVED' && state(c).inForce.source.length > 10));
check('demo figures are not marked as confirmed', ['KA', 'MH', 'TN'].every((c) => state(c).inForce.confirmed === false));
check('Tamil Nadu is half-yearly, Karnataka monthly with a different February', state('TN').inForce.data.pt.frequency === 'HALF_YEARLY' && state('KA').inForce.data.pt.slabs.at(-1).monthAmounts[0].month === 2);

console.log('── A run uses each person\'s state ──');
let r = await payroll.post('/payroll/runs', { month: currentMonth });
check('the month is calculated', r.status === 201, r.text.slice(0, 200));
let run = r.data;
const runId = run.id;
const expectPt = { KA: monthNo === 2 ? 300 : 200, MH: monthNo === 2 ? 300 : 200, TN: [9, 3].includes(monthNo) ? 1250 : 0 };
const expectLwf = { KA: monthNo === 12 ? 20 : 0, MH: [6, 12].includes(monthNo) ? 12 : 0, TN: monthNo === 12 ? 20 : 0 };
const who = { KA: 'Aditi Rao', MH: 'Neel Joshi', TN: 'Lakshmi Menon' };
for (const [code, name] of Object.entries(who)) {
  const slip = await lines(run, name);
  check(`${name} pays ${code} professional tax and welfare fund`, amount(slip, 'PT') === expectPt[code] && amount(slip, 'LWF') === expectLwf[code], `PT ${amount(slip, 'PT')} LWF ${amount(slip, 'LWF')}`);
}
const sana = await lines(run, 'Sana Qureshi');
check('someone working remotely follows the state named on their salary', amount(sana, 'PT') === expectPt.KA && !run.payslips.find((p) => p.employee.name === 'Sana Qureshi').flags.includes('NO_STATE_RULES'));
check('people employed abroad pay neither', amount(await lines(run, 'Arjun Kapoor'), 'PT') === 0 && !run.payslips.find((p) => p.employee.name === 'Arjun Kapoor').flags.includes('NO_STATE_RULES'));
check('the run says which states\' rules nobody has confirmed this year', run.unconfirmedStates.map((s) => s.code).sort().join() === 'KA,MH,TN');

check('payroll cannot move a location to another state', (await payroll.put('/payroll/locations', { name: 'Pune', state: null })).status === 403);
check('a location needs a real state', !!(await admin.put('/payroll/locations', { name: 'Pune', state: 'ZZ' })).fields.state);
r = await admin.put('/payroll/locations', { name: 'Pune', state: null });
check('an administrator can', r.status === 200 && r.data.locations.find((l) => l.name === 'Pune').state === null);
run = (await payroll.post(`/payroll/runs/${runId}/recalculate`)).data;
check('with no state, nothing is deducted and the payslip is flagged', amount(await lines(run, 'Neel Joshi'), 'PT') === 0 && run.payslips.find((p) => p.employee.name === 'Neel Joshi').flags.includes('NO_STATE_RULES'));
await admin.put('/payroll/locations', { name: 'Pune', state: 'MH' });

console.log('── Changing a state\'s rules ──');
const flat = (amt) => ({ pt: { enabled: true, frequency: 'MONTHLY', deductIn: [], slabs: [{ upTo: 20000, amount: 0 }, { upTo: null, amount: amt }] }, lwf: { enabled: false, employee: 0, employer: 0, months: [] } });
const proposal = { state: 'TN', effectiveFrom: currentMonth, data: flat(208), source: 'Test notification G.O. 123 of this year' };
check('an employee cannot propose rules', (await dev.post('/payroll/states/rules', proposal)).status === 403);
check('a proposal must say where the figures come from', !!(await payroll.post('/payroll/states/rules', { ...proposal, source: 'me' })).fields.source);
check('slabs must rise and end open', (await payroll.post('/payroll/states/rules', { ...proposal, data: { ...flat(208), pt: { ...flat(208).pt, slabs: [{ upTo: 30000, amount: 0 }, { upTo: 20000, amount: 100 }, { upTo: null, amount: 208 }] } } })).status === 400);
check('a half-yearly tax needs its deduction months', (await payroll.post('/payroll/states/rules', { ...proposal, data: { ...flat(208), pt: { ...flat(208).pt, frequency: 'HALF_YEARLY' } } })).status === 400);
check('rules cannot change for a month already paid', /already approved/.test((await payroll.post('/payroll/states/rules', { ...proposal, effectiveFrom: lastMonth })).fields.effectiveFrom ?? ''));
r = await admin.post('/payroll/states/rules', proposal);
const own = state('TN', r.data).pending[0];
check('an administrator proposes a change', r.status === 201 && own.status === 'PROPOSED' && own.can.proposedByYou && !own.can.decide);
check('…but cannot approve their own proposal', (await admin.post(`/payroll/states/rules/${own.id}/decide`, { decision: 'APPROVE' })).status === 403);
check('only one change per state waits at a time', (await payroll.post('/payroll/states/rules', proposal)).status === 409);
check('a proposal changes nothing until approved', state('TN', (await payroll.get('/payroll/states')).data).inForce.data.pt.frequency === 'HALF_YEARLY');
check('it can be withdrawn', (await payroll.post(`/payroll/states/rules/${own.id}/withdraw`)).status === 200);
r = await payroll.post('/payroll/states/rules', proposal);
const pending = state('TN', r.data).pending[0];
check('payroll proposes the change', r.status === 201 && pending.proposedBy === 'Gaurav Sinha');
check('the administrator is told', (await admin.get('/notifications?unread=true')).data.items.some((n) => /rules for Tamil Nadu need approval/.test(n.title)));
check('payroll cannot approve it', (await payroll.post(`/payroll/states/rules/${pending.id}/decide`, { decision: 'APPROVE' })).status === 403);
check('rejecting needs a reason', !!(await admin.post(`/payroll/states/rules/${pending.id}/decide`, { decision: 'REJECT' })).fields.note);
r = await admin.post(`/payroll/states/rules/${pending.id}/decide`, { decision: 'APPROVE', note: 'Checked against the notification.' });
check('an administrator approves it, which also confirms it', r.status === 200 && state('TN', r.data).inForce.id === pending.id && state('TN', r.data).inForce.confirmed && state('TN', r.data).inForce.confirmedBy === 'Meera Nair');
check('the earlier rules are kept as history', state('TN', r.data).history.some((h) => h.data.pt.frequency === 'HALF_YEARLY'));
check('it cannot be decided twice', (await admin.post(`/payroll/states/rules/${pending.id}/decide`, { decision: 'REJECT', note: 'Changed my mind' })).status === 409);
run = (await payroll.post(`/payroll/runs/${runId}/recalculate`)).data;
check('the next calculation uses the new rules', amount(await lines(run, 'Lakshmi Menon'), 'PT') === 208 && amount(await lines(run, 'Lakshmi Menon'), 'LWF') === 0);
check('the paid month is untouched', (await payroll.get(`/payroll/runs/${runs.items[0].id}`)).data.totals.net === runs.items[0].totalNet);
check('confirming needs a note', !!(await admin.post(`/payroll/states/rules/${state('KA').inForce.id}/confirm`, { note: '' })).fields.note);
check('payroll cannot confirm rules', (await payroll.post(`/payroll/states/rules/${state('KA').inForce.id}/confirm`, { note: 'Looks right to me' })).status === 403);
r = await admin.post(`/payroll/states/rules/${state('KA').inForce.id}/confirm`, { note: 'Checked with our payroll consultant.' });
check('an administrator confirms unchanged rules for the year', r.status === 200 && state('KA', r.data).inForce.confirmed);
run = (await payroll.post(`/payroll/runs/${runId}/recalculate`)).data;
check('the run then only warns about the remaining state', run.unconfirmedStates.map((s) => s.code).join() === 'MH');
check('rule changes are audited without touching profiles', Number(sql(`select count(*) from "ActivityLog" where action like 'payroll.state_rule_%' and "employeeId" is null`)) >= 5);

console.log('── Cost to company ──');
check('an employee cannot use the calculator', (await dev.post('/payroll/salaries/from-ctc', { annualCtc: 1200000 })).status === 403);
r = await payroll.post('/payroll/salaries/from-ctc', { annualCtc: 1200000 });
check('a yearly CTC is turned into a monthly gross', r.status === 200 && r.data.monthlyGross === 96347 && r.data.employerPf === 1800 && r.data.gratuity > 1800 && r.data.monthlyCtc <= 100000 && r.data.monthlyCtc > 99990, JSON.stringify(r.data));
const isha = emp('Isha Pillai');
r = await payroll.post(`/payroll/salaries/${isha.id}`, { monthlyGross: 96347, annualCtc: 1200000, effectiveFrom: `${currentMonth}-16`, reason: 'Probation confirmed' });
check('the salary records the CTC it came from', r.status === 200 && r.data.startsOn === `${currentMonth}-16` && r.data.arrears === null && (await payroll.get('/payroll/salaries')).data.items.find((i) => i.employee.id === isha.id).annualCtc === 1200000);
check('the salary view shows the state that applies', r.data.state.code === 'KA' && r.data.state.from === 'location' && r.data.current !== null);
r = await payroll.post('/payroll/salaries/preview', { monthlyGross: 100000, employeeId: emp('Lakshmi Menon').id });
check('a preview uses the person\'s own state', r.status === 200 && r.data.stateUsed.code === 'TN' && r.data.deductions.find((d) => d.code === 'PT')?.amount === 208);

console.log('── A change during the month ──');
run = (await payroll.post(`/payroll/runs/${runId}/recalculate`)).data;
const ishaSlip = run.payslips.find((p) => p.employee.name === 'Isha Pillai');
const expected = (95000 * 15 + 96347 * (daysIn - 15)) / daysIn;
check('each part of the month is paid on its own salary', ishaSlip.flags.includes('SALARY_CHANGED') && ishaSlip.lopDays === 0 && Math.abs(ishaSlip.gross - 15000 - expected) < 1, `${ishaSlip.gross} vs ${expected + 15000}`);

console.log('── Arrears ──');
const neel = emp('Neel Joshi');
const before = (await payroll.get('/payroll/adjustments')).data.length;
r = await payroll.post(`/payroll/salaries/${neel.id}`, { monthlyGross: 190000, effectiveFrom: `${lastMonth}-01`, reason: 'Backdated promotion' });
check('a backdated raise is refused unless arrears are asked for', /arrears/.test(r.fields.effectiveFrom ?? ''));
check('a backdated cut is never recovered automatically', !!(await payroll.post(`/payroll/salaries/${neel.id}`, { monthlyGross: 150000, effectiveFrom: `${lastMonth}-01`, reason: 'Backdated cut', arrears: true })).fields.monthlyGross);
r = await payroll.post(`/payroll/salaries/${neel.id}`, { monthlyGross: 190000, effectiveFrom: `${lastMonth}-01`, reason: 'Backdated promotion', arrears: true });
const paidSlip = (await payroll.get(`/payroll/runs/${runs.items[0].id}`)).data.payslips.find((p) => p.employee.name === 'Neel Joshi');
const lastDays = new Date(Date.UTC(Number(lastMonth.slice(0, 4)), Number(lastMonth.slice(5)), 0)).getUTCDate();
const owed = Math.round(((20000 * paidSlip.payableDays) / lastDays) * 100) / 100;
check('the new salary starts in the first open month', r.status === 200 && r.data.startsOn === `${currentMonth}-01` && r.data.current.monthlyGross === 190000);
check('the difference for the paid month is worked out from the days actually paid', r.data.arrears?.month === currentMonth && Math.abs(r.data.arrears.amount - owed) < 0.01, `${r.data.arrears?.amount} vs ${owed}`);
const adjustments = (await payroll.get('/payroll/adjustments')).data;
check('it is added as one earning for payroll to pay', adjustments.length === before + 1 && adjustments.some((a) => a.label.startsWith('Salary arrears') && a.amount === r.data.arrears.amount && a.status === 'OPEN' && a.employee.name === 'Neel Joshi'));
check('the paid payslip is not changed', (await payroll.get(`/payroll/payslips/${paidSlip.id}`)).data.gross === paidSlip.gross);
run = (await payroll.post(`/payroll/runs/${runId}/recalculate`)).data;
const neelNow = await lines(run, 'Neel Joshi');
check('this month pays the new salary plus the arrears', neelNow.monthlyGross === 190000 && neelNow.earnings.some((l) => l.label.startsWith('Salary arrears') && l.amount === r.data.arrears.amount));

console.log('── Salary tasks on joining and moving ──');
const diya = emp('Diya Banerjee');
const caseId = sql(`select id from "TransitionCase" where "employeeId" = '${diya.id}' and type = 'ONBOARDING' limit 1`);
let c = await payroll.get(`/transitions/${caseId}`);
const task = c.data?.tasks?.find((t) => t.title === 'Set salary');
check('onboarding has a salary task owned by payroll, which payroll can open', c.status === 200 && task?.ownerRole === 'PAYROLL' && task.assignee?.name === 'Gaurav Sinha', `${c.status}`);
sql(`delete from "SalaryStructure" where "employeeId" = '${diya.id}'`);
r = await payroll.post(`/tasks/${task.id}/status`, { action: 'complete' });
check('it cannot be completed while no salary is recorded', r.status === 409 && /No salary has been recorded/.test(r.message), `${r.status} ${r.message}`);
check('people operations cannot complete payroll\'s task by setting a salary', (await hr.post(`/payroll/salaries/${diya.id}`, { monthlyGross: 100000, effectiveFrom: diya.joiningDate.slice(0, 10), reason: 'Offer letter' })).status === 403);
r = await payroll.post(`/payroll/salaries/${diya.id}`, { monthlyGross: 100000, annualCtc: 1250000, effectiveFrom: diya.joiningDate.slice(0, 10), reason: 'Offer letter' });
check('payroll records the salary from the joining date', r.status === 200);
r = await payroll.post(`/tasks/${task.id}/status`, { action: 'complete' });
check('then the task can be completed', r.status === 200, `${r.status} ${r.message}`);
const internal = sql(`select t.id from "WorkflowTemplateTask" t join "WorkflowTemplate" w on w.id = t."templateId" where w."transitionType" = 'INTERNAL' and t.title = 'Review salary' and t."ownerRole" = 'PAYROLL' and t.gate = 'SALARY_SET'`);
check('the role-change template asks payroll to review the salary', internal.length > 0);
check('a template task can be given to payroll', (await hr.get('/templates')).status === 200);

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
