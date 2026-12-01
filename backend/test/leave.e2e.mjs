/**
 * End-to-end check of leave and attendance: balances, requests, approvals,
 * separation of duties, scope, concurrency, clocking and corrections.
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
    return { status: r.status, data, message: data?.error?.message ?? '', fields: data?.error?.details?.fields ?? {} };
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), put: (p, b) => call('PUT', p, b), del: (p) => call('DELETE', p) };
}

const hr = await login('ananya.krishnan');
const admin = await login('meera.nair');
const dev = await login('dev.malhotra'); // leaves in 9 days; reports to Vikram
const vikram = await login('vikram.desai');
const arjun = await login('arjun.kapoor'); // another department's manager
const diya = await login('diya.banerjee'); // has not joined yet
const karthik = await login('karthik.iyer'); // Harsh's manager

// Calendar helpers that agree with the server's rules.
const policy = (await dev.get('/work-policy')).data;
const today = (await dev.get('/leave/me')).data.today.slice(0, 10);
const year = Number(today.slice(0, 4));
const holidays = new Set([...(await dev.get(`/holidays?year=${year}`)).data.items, ...(await dev.get(`/holidays?year=${year + 1}`)).data.items].filter((h) => !h.location || h.location === 'Bengaluru').map((h) => h.date.slice(0, 10)));
const add = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const working = (iso) => policy.workdays.includes(new Date(`${iso}T00:00:00Z`).getUTCDay()) && !holidays.has(iso);
/** The nth working day after (or before) today. */
const workday = (n) => {
  let d = today;
  for (let left = Math.abs(n); left > 0; ) { d = add(d, n < 0 ? -1 : 1); if (working(d)) left--; }
  return d;
};
const types = Object.fromEntries((await dev.get('/leave/me')).data.balances.map((b) => [b.code, b.leaveTypeId]));
const bal = async (who, code) => (await who.get('/leave/me')).data.balances.find((b) => b.code === code);
const sameYear = (a, b) => a.slice(0, 4) === b.slice(0, 4);

console.log('── Balances ──');
let me = (await dev.get('/leave/me')).data;
check('an employee sees a balance for each leave type', me.linked && ['EL', 'CL', 'SL', 'LWP'].every((c) => me.balances.some((b) => b.code === c)));
const el = me.balances.find((b) => b.code === 'EL');
check('earned leave accrues monthly; days already requested are held back', el.granted === 1.5 * (new Date(`${today}T00:00:00Z`).getUTCMonth() + 1) && el.pending === 2 && el.available === el.balance - 2, JSON.stringify(el));
check('unpaid leave has no balance', me.balances.find((b) => b.code === 'LWP').tracksBalance === false);
check('someone who has not joined has no leave to request', (await diya.get('/leave/me')).data.canRequest === false && (await diya.post('/leave/requests', { leaveTypeId: types.CL, startDate: workday(12), endDate: workday(12) })).status === 403);

console.log('── Requesting ──');
const sat = (() => { let d = today; while (new Date(`${d}T00:00:00Z`).getUTCDay() !== 6) d = add(d, 1); return d; })();
let r = await dev.post('/leave/preview', { leaveTypeId: types.CL, startDate: sat, endDate: add(sat, 1) });
check('a weekend costs no leave, and the form is told so', r.data.days === 0 && /no working days/.test(r.data.problem));
r = await dev.post('/leave/preview', { leaveTypeId: types.CL, startDate: workday(1), endDate: workday(1), startHalf: true });
check('a half day costs half a day', r.data.days === 0.5 && r.data.after === 7.5 && r.data.problem === null, JSON.stringify(r.data));
r = await dev.post('/leave/requests', { leaveTypeId: types.CL, startDate: workday(2), endDate: workday(1) });
check('the last day cannot be before the first', r.status === 400 && !!r.fields.endDate);
r = await dev.post('/leave/requests', { leaveTypeId: types.CL, startDate: workday(12), endDate: workday(12) });
check('leave after the last working day is refused', r.status === 400 && /last working day/.test(r.fields.endDate ?? ''));
const pendingDev = me.requests.find((x) => x.status === 'PENDING');
r = await dev.post('/leave/requests', { leaveTypeId: types.CL, startDate: pendingDev.startDate.slice(0, 10), endDate: pendingDev.startDate.slice(0, 10) });
check('overlapping an existing request is refused', r.status === 400 && /overlaps/.test(r.fields.startDate ?? ''));
r = await vikram.post('/leave/requests', { leaveTypeId: types.CL, startDate: workday(20), endDate: workday(29) });
check('a request larger than the balance is refused', !sameYear(workday(20), workday(29)) || (r.status === 400 && /available/.test(r.fields.leaveTypeId ?? '')), r.message);
r = await vikram.post('/leave/requests', { leaveTypeId: types.LWP, startDate: workday(20), endDate: workday(20), startHalf: false });
check('leave without a balance can always be requested', r.status === 201 && r.data.days === 1);
await vikram.post(`/leave/requests/${r.data.id}/cancel`);

// Two requests at the same moment that together exceed the balance: exactly one may succeed.
const a = [workday(30), workday(34)], b = [workday(36), workday(40)];
if (sameYear(a[0], a[1]) && sameYear(b[0], b[1])) {
  const both = await Promise.all([vikram.post('/leave/requests', { leaveTypeId: types.CL, startDate: a[0], endDate: a[1] }), vikram.post('/leave/requests', { leaveTypeId: types.CL, startDate: b[0], endDate: b[1] })]);
  check('two simultaneous requests cannot spend the same days', both.filter((x) => x.status === 201).length === 1 && both.filter((x) => x.status === 400).length === 1, both.map((x) => x.status).join(','));
  for (const x of both) if (x.status === 201) await vikram.post(`/leave/requests/${x.data.id}/cancel`);
} else console.log('SKIP  simultaneous requests (dates cross a year boundary)');

console.log('── Deciding ──');
let queue = (await vikram.get('/leave/approvals')).data;
const devReq = queue.items.find((i) => i.employee.name === 'Dev Malhotra');
check('a manager sees their team\'s pending requests, with the balance', !!devReq && devReq.balance === el.balance && devReq.can.decide && queue.items.every((i) => i.employee.name !== 'Vikram Desai'));
check('an employee with no reports has nothing to approve', (await dev.get('/leave/approvals')).data.total === 0);
check('nobody decides their own request', (await dev.post(`/leave/requests/${devReq.id}/decide`, { decision: 'APPROVE' })).status === 403);
check('a manager from another team cannot see or decide it', (await arjun.post(`/leave/requests/${devReq.id}/decide`, { decision: 'APPROVE' })).status === 404 && (await arjun.get('/leave/approvals')).data.items.every((i) => i.id !== devReq.id));
r = await vikram.post(`/leave/requests/${devReq.id}/decide`, { decision: 'REJECT' });
check('rejecting needs a reason', r.status === 400 && !!r.fields.note);
r = await vikram.post(`/leave/requests/${devReq.id}/decide`, { decision: 'APPROVE', note: 'Enjoy the move.' });
check('the manager approves', r.status === 200 && r.data.status === 'APPROVED' && r.data.decidedBy === 'Vikram Desai');
let after = await bal(dev, 'EL');
check('approval takes the days from the balance', after.balance === el.balance - 2 && after.pending === 0 && after.taken === 2, JSON.stringify(after));
check('a request cannot be decided twice', (await vikram.post(`/leave/requests/${devReq.id}/decide`, { decision: 'REJECT', note: 'Changed my mind' })).status === 409);
check('the employee is told', (await dev.get('/notifications?unread=true')).data.items.some((n) => n.title === 'Leave approved'));
r = await dev.post(`/leave/requests/${devReq.id}/cancel`);
after = await bal(dev, 'EL');
check('cancelling approved leave before it starts gives the days back', r.status === 200 && r.data.status === 'CANCELLED' && after.balance === el.balance && after.taken === 0);
const ledger = (await vikram.get(`/leave/employees/${devReq.employee.id}`)).data.ledger;
check('…and both the deduction and the reversal stay on the ledger', ledger.some((l) => l.kind === 'TAKEN' && l.days === -2) && ledger.some((l) => l.kind === 'REVERSAL' && l.days === 2));

const hrQueue = (await hr.get('/leave/approvals')).data;
check('people operations see every team\'s requests except their own', hrQueue.items.some((i) => i.employee.name === 'Isha Pillai') && hrQueue.items.every((i) => i.employee.name !== 'Ananya Krishnan'));
const ownReq = (await hr.get('/leave/me')).data.requests.find((x) => x.status === 'PENDING');
check('…and cannot approve their own', (await hr.post(`/leave/requests/${ownReq.id}/decide`, { decision: 'APPROVE' })).status === 403);
check('their manager can', (await admin.post(`/leave/requests/${ownReq.id}/decide`, { decision: 'APPROVE' })).status === 200);
r = await hr.post(`/leave/requests/${ownReq.id}/cancel`);
check('approved leave can be withdrawn by its owner before it starts', r.status === 200);

console.log('── Calendar and privacy ──');
let cal = (await vikram.get(`/leave/calendar?from=${today}&to=${add(today, 30)}`)).data;
check('a manager sees who in their team is off', cal.items.some((i) => i.employee.name === 'Sana Qureshi') && cal.items.every((i) => !('reason' in i)));
cal = (await dev.get(`/leave/calendar?from=${add(today, -20)}&to=${add(today, 30)}`)).data;
check('an employee sees only their own leave there', cal.items.every((i) => i.employee.name === 'Dev Malhotra'));
check('another team\'s balances are not visible', (await arjun.get(`/leave/employees/${devReq.employee.id}`)).status === 404);

console.log('── Administration ──');
check('employees and managers cannot manage leave types', (await dev.get('/leave/types')).status === 403 && (await vikram.post('/leave/types', {})).status === 403);
r = await hr.post('/leave/types', { name: 'Bereavement leave', code: 'bl', annualDays: 5, accrual: 'UPFRONT', carryForwardMax: 0, isPaid: true, tracksBalance: true, allowHalfDay: false });
check('people operations add a leave type', r.status === 201 && r.data.code === 'BL');
const bl = await bal(dev, 'BL');
check('…and everyone is granted it', bl?.balance === 5, JSON.stringify(bl));
check('a duplicate code is refused', (await hr.post('/leave/types', { name: 'Again', code: 'BL', annualDays: 1, accrual: 'UPFRONT', carryForwardMax: 0, isPaid: true, tracksBalance: true, allowHalfDay: true })).status === 409);
r = await dev.post('/leave/requests', { leaveTypeId: bl.leaveTypeId, startDate: workday(1), endDate: workday(1), startHalf: true });
check('a type that does not allow half days refuses one', r.status === 400 && /half day/.test(r.fields.startHalf ?? ''));
r = await hr.post('/leave/adjustments', { employeeId: devReq.employee.id, leaveTypeId: types.SL, days: 2, note: 'Carried over from the previous system.' });
check('a balance can be adjusted, with a reason', r.status === 200 && r.data.balances.find((x) => x.code === 'SL').balance === 12 && r.data.ledger[0].kind === 'ADJUSTMENT');
check('an adjustment needs a reason', (await hr.post('/leave/adjustments', { employeeId: devReq.employee.id, leaveTypeId: types.SL, days: 1, note: '' })).status === 400);
check('a balance cannot be adjusted below zero', (await hr.post('/leave/adjustments', { employeeId: devReq.employee.id, leaveTypeId: types.SL, days: -50, note: 'Too many days' })).status === 400);
const hrEmp = (await hr.get('/employees?q=Ananya')).data.items[0];
check('nobody adjusts their own balance', (await hr.post('/leave/adjustments', { employeeId: hrEmp.id, leaveTypeId: types.SL, days: 5, note: 'A gift to myself' })).status === 403);
const d1 = workday(3);
const before = (await vikram.post('/leave/preview', { leaveTypeId: types.EL, startDate: d1, endDate: d1 })).data.days;
r = await hr.post('/holidays', { date: d1, name: 'Founders day', location: '' });
const afterHol = (await vikram.post('/leave/preview', { leaveTypeId: types.EL, startDate: d1, endDate: d1 })).data.days;
check('a new holiday stops costing leave straight away', r.status === 201 && before === 1 && afterHol === 0);
check('holidays are managed only by people operations', (await dev.post('/holidays', { date: d1, name: 'Mine' })).status === 403 && (await dev.del(`/holidays/${r.data.id}`)).status === 403);
check('a holiday can be removed', (await hr.del(`/holidays/${r.data.id}`)).status === 204);

console.log('── Clocking in and out ──');
let att = (await dev.get('/attendance/me')).data;
const workingToday = working(today);
check('the attendance page shows the month and today', att.linked && att.days.length >= 28 && att.clock.clockedIn === false);
check('someone who has not joined cannot clock in', (await diya.post('/attendance/clock-in')).status === 403);
r = await dev.post('/attendance/clock-in');
check('an employee clocks in', r.status === 200 && r.data.clock.clockedIn && !!r.data.clock.since && r.data.clock.status === 'IN_PROGRESS');
check('clocking in twice is refused', (await dev.post('/attendance/clock-in')).status === 409);
r = await dev.post('/attendance/clock-out');
check('…and clocks out', r.status === 200 && r.data.clock.clockedIn === false && r.data.days.find((d) => d.date.slice(0, 10) === today).lastOut !== null);
check('clocking out twice is refused', (await dev.post('/attendance/clock-out')).status === 409);
check('past months can be opened', (await dev.get(`/attendance/me?month=${add(today, -40).slice(0, 7)}`)).data.month === add(today, -40).slice(0, 7));

console.log('── Team view ──');
check('an employee with no reports has no team view', (await dev.get('/attendance/team')).status === 403);
let team = (await vikram.get('/attendance/team')).data;
check('a manager sees their reporting line for a day', team.total === 6 && team.items.some((i) => i.employee.name === 'Dev Malhotra') && team.items.every((i) => i.employee.name !== 'Arjun Kapoor'), `total ${team.total}`);
const all = (await hr.get('/attendance/team')).data;
check('people operations see everyone who has joined', all.total === 20 && all.counts.in + all.counts.notIn + all.counts.onLeave + all.counts.missingOut + all.counts.off === 20, JSON.stringify(all.counts));
check('a future date is refused', (await hr.get(`/attendance/team?date=${add(today, 1)}`)).status === 400);
check('a manager can open a report\'s month; another manager cannot', (await vikram.get(`/attendance/employees/${devReq.employee.id}`)).status === 200 && (await arjun.get(`/attendance/employees/${devReq.employee.id}`)).status === 404);

console.log('── Corrections ──');
const past = workday(-3);
check('a correction for a future date is refused', (await dev.post('/attendance/corrections', { date: add(today, 1), clockIn: '09:00', clockOut: '18:00', reason: 'Planning ahead' })).status === 400);
check('…as is one older than 30 days', (await dev.post('/attendance/corrections', { date: add(today, -45), clockIn: '09:00', clockOut: '18:00', reason: 'Long ago' })).status === 400);
check('…or longer than any real shift', /16 hours/.test((await dev.post('/attendance/corrections', { date: past, clockIn: '06:00', clockOut: '23:30', reason: 'Very long day' })).fields.clockOut ?? ''));
r = await dev.post('/attendance/corrections', { date: past, clockIn: '10:00', clockOut: '19:30', reason: 'Card reader was down; I was on site.' });
check('an employee requests a correction', r.status === 201 && r.data.status === 'PENDING' && r.data.minutes === 570 && r.data.clockIn === '10:00');
const corrId = r.data.id;
check('a second one for the same day waits for the first', (await dev.post('/attendance/corrections', { date: past, clockIn: '10:00', clockOut: '19:00', reason: 'Again please' })).status === 400);
check('nobody approves their own correction', (await dev.post(`/attendance/corrections/${corrId}/decide`, { decision: 'APPROVE' })).status === 403);
check('another team\'s manager cannot', (await arjun.post(`/attendance/corrections/${corrId}/decide`, { decision: 'APPROVE' })).status === 404);
const corrections = (await vikram.get('/attendance/corrections')).data;
check('the approver sees what was recorded beside what is requested', corrections.items.some((c) => c.id === corrId && c.recorded && c.recorded.minutes > 0));
r = await vikram.post(`/attendance/corrections/${corrId}/decide`, { decision: 'APPROVE' });
att = (await dev.get(`/attendance/me?month=${past.slice(0, 7)}`)).data;
const fixed = att.days.find((d) => d.date.slice(0, 10) === past);
check('approval replaces the day\'s hours and marks it corrected', r.status === 200 && fixed.workedMinutes === 570 && fixed.regularised && fixed.status === 'PRESENT');
check('a correction cannot be decided twice', (await vikram.post(`/attendance/corrections/${corrId}/decide`, { decision: 'APPROVE' })).status === 409);

const harsh = (await karthik.get('/attendance/corrections')).data.items.find((c) => c.employee.name === 'Harsh Vardhan');
if (harsh) {
  check('a missed clock-out shows as missing, not as hours worked', harsh.recorded.clockOut === null && harsh.recorded.minutes === 0);
  const day = harsh.date.slice(0, 10);
  const beforeFix = (await hr.get(`/attendance/team?date=${day}&q=Harsh`)).data.items[0];
  r = await karthik.post(`/attendance/corrections/${harsh.id}/decide`, { decision: 'REJECT' });
  check('rejecting a correction needs a reason', r.status === 400 && !!r.fields.note);
  await karthik.post(`/attendance/corrections/${harsh.id}/decide`, { decision: 'APPROVE' });
  const afterFix = (await hr.get(`/attendance/team?date=${day}&q=Harsh`)).data.items[0];
  check('approving the correction closes the day', beforeFix.status === 'MISSING_OUT' && afterFix.status === 'PRESENT' && afterFix.regularised);
} else console.log(`SKIP  missed clock-out (${workingToday ? 'no seeded correction' : 'seeded on a day off'})`);

console.log('── Leave shows in attendance ──');
const sana = (await hr.get('/employees?q=Sana')).data.items[0];
const sanaLeave = (await hr.get(`/leave/calendar?from=${today}&to=${add(today, 30)}`)).data.items.find((i) => i.employee.id === sana.id && i.status === 'APPROVED');
const sanaMonth = (await hr.get(`/attendance/employees/${sana.id}?month=${sanaLeave.startDate.slice(0, 7)}`)).data;
check('approved leave appears on the attendance calendar', sanaMonth.days.find((d) => d.date.slice(0, 10) === sanaLeave.startDate.slice(0, 10)).status === 'ON_LEAVE');

console.log('── Working-time policy ──');
check('only people operations change the policy', (await dev.put('/work-policy', policy)).status === 403);
check('an unknown time zone is refused', (await hr.put('/work-policy', { ...policy, timezone: 'Mars/Olympus' })).status === 400);
check('a half day must be shorter than a full day', (await hr.put('/work-policy', { ...policy, minHalfDayMinutes: 600 })).status === 400);
r = await hr.put('/work-policy', { ...policy, minFullDayMinutes: 450 });
check('the policy can be changed', r.status === 200 && r.data.minFullDayMinutes === 450);
await hr.put('/work-policy', policy);

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
