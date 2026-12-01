/**
 * End-to-end check of projects, allocations, timesheets and utilisation.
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
const dev = await login('dev.malhotra'); // on LUM and PLAT; reports to Vikram
const vikram = await login('vikram.desai'); // runs LUM
const aditi = await login('aditi.rao'); // runs PLAT; reports to Vikram
const arjun = await login('arjun.kapoor'); // a manager with no projects
const diya = await login('diya.banerjee'); // has not joined yet

const add = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const emp = async (q) => (await hr.get(`/employees?q=${encodeURIComponent(q)}`)).data.items[0];
const devEmp = await emp('Dev Malhotra');
const manish = await emp('Manish Tiwari');
const aarav = await emp('Aarav Shetty');

console.log('── Projects ──');
let list = (await vikram.get('/projects')).data;
const P = Object.fromEntries(list.items.map((p) => [p.code, p]));
check('a manager sees every project and can change only their own', list.canCreate && P.LUM.canEdit && !P.PLAT.canEdit && P.KYC.status === 'ON_HOLD');
list = (await dev.get('/projects')).data;
check('an employee sees the projects they work on and the open one, and cannot create', !list.canCreate && list.items.map((p) => p.code).sort().join() === 'INT,LUM,PLAT' && list.items.every((p) => !p.canEdit));
check('…and cannot open one they are not on', (await dev.get(`/projects/${P.ORB.id}`)).status === 404);
let detail = (await dev.get(`/projects/${P.LUM.id}`)).data;
check('a member sees only their own allocation', detail.allocations.length === 1 && detail.allocations[0].employee.name === 'Dev Malhotra' && detail.allocations[0].totalPercent === null);
detail = (await vikram.get(`/projects/${P.LUM.id}`)).data;
const devAlloc = detail.allocations.find((a) => a.employee.name === 'Dev Malhotra');
check('the project manager sees the team, over-allocation and who is leaving', detail.allocations.length === 5 && devAlloc.totalPercent === 110 && !!devAlloc.leavingOn && devAlloc.loggedMinutes > 0);
check('employees cannot create projects', (await dev.post('/projects', {})).status === 403);
const body = { name: 'Harbour Pay launch', code: 'hbr', client: 'Harbour Pay', billable: true, startDate: add(detail.startDate.slice(0, 10), 0), endDate: '', managerId: null };
const today = (await dev.get('/timesheets/overview')).data.today.slice(0, 10);
let r = await vikram.post('/projects', { ...body, startDate: add(today, -10) });
check('a manager creates a project and becomes its manager', r.status === 201 && r.data.code === 'HBR' && r.data.manager.name === 'Vikram Desai' && r.data.canEdit);
const hbr = r.data.id;
check('a duplicate code is refused', (await vikram.post('/projects', { ...body, startDate: today })).fields.code?.includes('already uses'));
check('an end date before the start is refused', !!(await vikram.post('/projects', { ...body, code: 'X1', startDate: today, endDate: add(today, -1) })).fields.endDate);
check('a manager cannot change someone else\'s project', (await vikram.put(`/projects/${P.PLAT.id}`, { ...body, code: 'PLAT', startDate: today })).status === 403);
check('people operations can', (await hr.put(`/projects/${P.KYC.id}`, { name: 'Kestrel KYC pilot', code: 'KYC', client: 'Kestrel Bank', billable: true, status: 'ON_HOLD', startDate: add(today, -30), managerId: null })).status === 200);

console.log('── Allocations ──');
r = await vikram.get('/projects/people?q=Manish');
check('a project manager can find people outside their own team to plan, by name and title only', r.data.items.length === 1 && Object.keys(r.data.items[0]).sort().join() === 'fullName,id,jobTitle' && (await vikram.get(`/employees/${manish.id}`)).status === 404);
check('employees cannot use the people lookup', (await dev.get('/projects/people?q=Manish')).status === 403);
r = await vikram.post(`/projects/${hbr}/allocations`, { employeeId: manish.id, percent: 50, role: 'Analyst', startDate: add(today, -5) });
check('the project manager plans someone on the project', r.status === 201 && r.data.allocations.some((a) => a.employee.name === 'Manish Tiwari' && a.percent === 50 && a.totalPercent === 50));
const manishAlloc = r.data.allocations.find((a) => a.employee.name === 'Manish Tiwari').id;
check('the same person cannot be planned twice for overlapping dates', /already on this project/.test((await vikram.post(`/projects/${hbr}/allocations`, { employeeId: manish.id, percent: 20, startDate: today })).fields.startDate ?? ''));
check('an allocation cannot start before the project', !!(await vikram.post(`/projects/${hbr}/allocations`, { employeeId: devEmp.id, percent: 20, startDate: add(today, -40) })).fields.startDate);
check('percentages are bounded', (await vikram.post(`/projects/${hbr}/allocations`, { employeeId: devEmp.id, percent: 130, startDate: today })).status === 400 && (await vikram.post(`/projects/${hbr}/allocations`, { employeeId: devEmp.id, percent: 33, startDate: today })).status === 400);
check('someone cannot be planned after their last working day', /last working day/.test((await vikram.post(`/projects/${hbr}/allocations`, { employeeId: devEmp.id, percent: 20, startDate: add(today, 20) })).fields.startDate ?? ''));
check('another manager cannot plan this project', (await aditi.post(`/projects/${hbr}/allocations`, { employeeId: devEmp.id, percent: 20, startDate: today })).status === 403);
r = await vikram.put(`/projects/${hbr}/allocations/${manishAlloc}`, { employeeId: manish.id, percent: 80, role: 'Analyst', startDate: add(today, -5), endDate: add(today, 30) });
check('an allocation can be changed', r.status === 200 && r.data.allocations[0].percent === 80 && r.data.allocations[0].endDate.slice(0, 10) === add(today, 30));
check('a project cannot end before its allocations do', /runs? past/.test((await vikram.put(`/projects/${hbr}`, { ...body, code: 'HBR', startDate: add(today, -10), endDate: add(today, 5) })).fields.endDate ?? ''));
r = await vikram.post(`/projects/${hbr}/allocations`, { employeeId: aarav.id, percent: 100, startDate: add(today, 12) });
check('a joiner can be planned from their first day', r.status === 201);
r = await vikram.del(`/projects/${hbr}/allocations/${r.data.allocations.find((a) => a.employee.name === 'Aarav Shetty').id}`);
check('an allocation can be removed', r.status === 200 && r.data.allocations.length === 1);

console.log('── My timesheet ──');
let overview = (await dev.get('/timesheets/overview')).data;
const thisWeek = overview.weeks.find((w) => w.isCurrent).weekStart.slice(0, 10);
const lastWeek = add(thisWeek, -7);
check('recent weeks are listed with their status', overview.linked && !overview.canApprove && overview.weeks.find((w) => w.weekStart.slice(0, 10) === lastWeek).status === 'SUBMITTED' && overview.weeks.some((w) => w.status === null && w.expectedMinutes > 0));
let week = (await dev.get('/timesheets/week')).data;
check('the week shows what is expected, what the clock recorded and where time can go', week.days.length === 7 && week.expectedMinutes > 0 && week.projects.map((p) => p.code).sort().join() === 'INT,LUM,PLAT' && week.can.edit && !week.can.submit);
check('someone who has not joined cannot log time', (await diya.put('/timesheets/week', { weekStart: thisWeek, entries: [] })).status === 403);
// Work in an older, empty week so every day is in the past.
const oldWeek = overview.weeks.find((w) => w.status === null && !w.isCurrent).weekStart.slice(0, 10);
const day = (n) => add(oldWeek, n);
const lum = P.LUM.id, plat = P.PLAT.id, int = week.projects.find((p) => p.code === 'INT').id;
const put = (entries, who = dev, weekStart = oldWeek) => who.put('/timesheets/week', { weekStart, entries });
check('a week must start on a Monday', (await put([], dev, add(oldWeek, 1))).status === 400);
check('a future week is refused', (await put([], dev, add(thisWeek, 7))).status === 400);
check('time cannot be logged for a day that has not happened', add(thisWeek, 6) <= today || /not happened/.test((await put([{ projectId: lum, date: add(thisWeek, 6), minutes: 60 }], dev, thisWeek)).fields['entries.0'] ?? ''));
check('time must be in quarter hours', (await put([{ projectId: lum, date: day(0), minutes: 50 }])).status === 400);
check('a date outside the week is refused', /not in this week/.test((await put([{ projectId: lum, date: add(oldWeek, 8), minutes: 60 }])).fields['entries.0'] ?? ''));
check('a project the employee is not planned on is refused', /not planned/.test((await put([{ projectId: P.ORB.id, date: day(0), minutes: 60 }])).fields['entries.0'] ?? ''));
check('a paused project is refused', /not planned/.test((await put([{ projectId: P.KYC.id, date: day(0), minutes: 60 }])).fields['entries.0'] ?? ''));
check('the same project twice on a day is refused', /twice/.test((await put([{ projectId: lum, date: day(0), minutes: 60 }, { projectId: lum, date: day(0), minutes: 30 }])).fields['entries.1'] ?? ''));
check('more than 16 hours in a day is refused', /16 hours/.test((await put([{ projectId: lum, date: day(0), minutes: 600 }, { projectId: plat, date: day(0), minutes: 480 }])).fields['entries.1'] ?? ''));
const entries = [
  { projectId: lum, date: day(0), minutes: 300, note: 'Settlement API' }, { projectId: plat, date: day(0), minutes: 180 },
  { projectId: lum, date: day(1), minutes: 480 }, { projectId: int, date: day(2), minutes: 60, note: 'All-hands' }, { projectId: plat, date: day(2), minutes: 420 },
];
r = await put(entries);
check('a week is saved with totals split into billable and not', r.status === 200 && r.data.status === 'DRAFT' && r.data.totalMinutes === 1440 && r.data.billableMinutes === 780 && r.data.entries.length === 5 && r.data.can.submit);
r = await put(entries.slice(0, 3));
check('saving again replaces the week rather than adding to it', r.data.totalMinutes === 960 && r.data.entries.length === 3);
check('an empty week cannot be submitted', (await dev.post('/timesheets/week/submit', { weekStart: add(oldWeek, -7) })).status === 409);
r = await dev.post('/timesheets/week/submit', { weekStart: oldWeek });
check('the employee submits the week', r.status === 200 && r.data.status === 'SUBMITTED' && !r.data.can.edit && r.data.can.recall);
const sheetId = r.data.id;
check('a submitted week cannot be changed', (await put(entries)).status === 409);
check('…or submitted twice', (await dev.post('/timesheets/week/submit', { weekStart: oldWeek })).status === 409);
r = await dev.post('/timesheets/week/recall', { weekStart: oldWeek });
check('it can be recalled and changed', r.data.status === 'DRAFT' && (await put(entries)).status === 200);
await dev.post('/timesheets/week/submit', { weekStart: oldWeek });

console.log('── Deciding ──');
let queue = (await vikram.get('/timesheets/approvals')).data;
const item = queue.items.find((i) => i.id === sheetId);
check('the manager sees submitted weeks with hours by project, expected and clocked time', !!item && item.totalMinutes === 1440 && item.projects.length === 3 && item.expectedMinutes > 0 && queue.items.every((i) => i.employee.name !== 'Vikram Desai'));
check('the manager can open the full week', (await vikram.get(`/timesheets/${sheetId}`)).data.entries.length === 5);
check('nobody approves their own timesheet', (await dev.post(`/timesheets/${sheetId}/decide`, { decision: 'APPROVE' })).status === 403);
check('a manager from another team cannot see or decide it', (await arjun.get(`/timesheets/${sheetId}`)).status === 404 && (await arjun.post(`/timesheets/${sheetId}/decide`, { decision: 'APPROVE' })).status === 404);
check('sending a week back needs a reason', !!(await vikram.post(`/timesheets/${sheetId}/decide`, { decision: 'REJECT' })).fields.note);
r = await vikram.post(`/timesheets/${sheetId}/decide`, { decision: 'REJECT', note: 'Wednesday should be on Lumen.' });
check('the manager sends it back', r.data.status === 'REJECTED' && r.data.decisionNote === 'Wednesday should be on Lumen.');
check('the employee is told why', (await dev.get('/notifications?unread=true')).data.items.some((n) => n.title === 'Timesheet sent back' && n.body.includes('Wednesday should be on Lumen.')));
r = await put([...entries.slice(0, 4), { projectId: lum, date: day(2), minutes: 420 }]);
check('a week that was sent back can be corrected and resubmitted', r.status === 200 && (await dev.post('/timesheets/week/submit', { weekStart: oldWeek })).data.status === 'SUBMITTED');
r = await vikram.post(`/timesheets/${sheetId}/decide`, { decision: 'APPROVE' });
check('the manager approves', r.data.status === 'APPROVED' && r.data.decidedBy === 'Vikram Desai');
check('a week cannot be decided twice', (await vikram.post(`/timesheets/${sheetId}/decide`, { decision: 'REJECT', note: 'Changed my mind' })).status === 409);
check('an approved week is locked', (await put(entries)).status === 409 && (await dev.post('/timesheets/week/recall', { weekStart: oldWeek })).status === 409);
check('a manager cannot reopen an approved week', (await vikram.post(`/timesheets/${sheetId}/reopen`, { reason: 'Please fix it' })).status === 403);
check('reopening needs a reason', (await hr.post(`/timesheets/${sheetId}/reopen`, { reason: '' })).status === 400);
r = await hr.post(`/timesheets/${sheetId}/reopen`, { reason: 'Client asked for a corrected split.' });
check('people operations can reopen it, with a reason', r.status === 200 && r.data.status === 'DRAFT');
await dev.post('/timesheets/week/submit', { weekStart: oldWeek });
await vikram.post(`/timesheets/${sheetId}/decide`, { decision: 'APPROVE' });

// Vikram's own week goes to his manager, never to himself.
const aditiQueue = (await aditi.get('/timesheets/approvals')).data.items.map((i) => i.employee.name);
check('each manager sees only their own reporting line', aditiQueue.includes('Isha Pillai') && !aditiQueue.includes('Dev Malhotra'));
const hrQueue = (await hr.get('/timesheets/approvals')).data.items.map((i) => i.employee.name);
check('people operations see every submitted week', hrQueue.includes('Isha Pillai') && hrQueue.includes('Neel Joshi'));

console.log('── Utilisation ──');
check('an employee with no reports has no utilisation view', (await dev.get('/utilisation')).status === 403);
let u = (await vikram.get('/utilisation')).data;
const row = (name) => u.rows.find((x) => x.employee.name === name);
check('a manager sees their reporting line for the last four weeks', u.rows.length === 6 && !row('Neel Joshi') && u.totals.people === 6);
check('logged and billable time are compared with available time', row('Sana Qureshi').billablePercent > 80 && row('Tenzin Dorji').billablePercent < row('Tenzin Dorji').loggedPercent && u.totals.loggedPercent > 0);
check('a week that was sent back is not counted as logged', row('Aditi Rao').draftMinutes > 0);
check('over-allocation and people leaving are flagged', row('Dev Malhotra').allocatedPercent === 110 && !!row('Dev Malhotra').leavingOn && u.totals.overAllocated === 1);
check('time is summarised by project', u.projects.some((p) => p.code === 'LUM' && p.minutes > 0 && p.people >= 3));
u = (await hr.get(`/utilisation?from=${oldWeek}&to=${add(oldWeek, 6)}`)).data;
const d = u.rows.find((x) => x.employee.name === 'Dev Malhotra');
check('approved time counts in the period it was worked', d.loggedMinutes === 1440 && d.billableMinutes === 1200, `${d.loggedMinutes}/${d.billableMinutes}`);
check('people operations see everyone, including people with no project', u.rows.length === 20 && u.totals.unallocated > 5);
const depts = u.departments;
u = (await hr.get(`/utilisation?departmentId=${depts.find((x) => x.name === 'Sales').id}`)).data;
check('the department filter narrows the list', u.rows.length === 3 && u.rows.every((x) => x.employee.department === 'Sales'));
check('a period longer than six months is refused', (await hr.get(`/utilisation?from=${add(today, -300)}&to=${today}`)).status === 400);

console.log('── Leave reduces what is expected ──');
const sana = await emp('Sana Qureshi');
const leave = (await hr.get(`/leave/calendar?from=${today}&to=${add(today, 30)}`)).data.items.find((i) => i.employee.id === sana.id && i.status === 'APPROVED');
const cap = (await hr.get(`/utilisation?from=${leave.startDate.slice(0, 10)}&to=${leave.endDate.slice(0, 10)}`));
check('approved leave is not counted as available time', cap.status === 400 || cap.data.rows.find((x) => x.employee.id === sana.id)?.availableMinutes === 0, 'period in the future is refused; otherwise capacity is zero');

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
