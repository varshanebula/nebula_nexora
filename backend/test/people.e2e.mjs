/**
 * End-to-end check of resignations, People Operations' approval of departures,
 * login-role suggestions, and module switches.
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
    return { status: r.status, data, text, message: data?.error?.message ?? '', code: data?.error?.code ?? '', fields: data?.error?.details?.fields ?? {} };
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), put: (p, b) => call('PUT', p, b), patch: (p, b) => call('PATCH', p, b) };
}
const sql = (q) => execFileSync('docker', ['exec', 'nexora-postgres-1', 'psql', '-U', 'nexora', '-d', 'nexora', '-At', '-c', q], { encoding: 'utf8' }).trim();
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

const [admin, hr, vikram, aditi, priya, dev, karthik, payroll, diya] = await Promise.all(['meera.nair', 'ananya.krishnan', 'vikram.desai', 'aditi.rao', 'priya.raman', 'dev.malhotra', 'karthik.iyer', 'gaurav.sinha', 'diya.banerjee'].map(login));
const everyone = (await hr.get('/employees?pageSize=100')).data.items;
const emp = (name) => everyone.find((e) => e.fullName === name);

console.log('── Resigning ──');
let mine = (await aditi.get('/resignations/mine')).data;
check('a current employee may resign', mine.linked && mine.canSubmit && mine.current === null);
check('someone already leaving cannot', (await dev.get('/resignations/mine')).data.canSubmit === false && (await dev.post('/resignations', { lastWorkingDay: day(30), reason: 'Moving to another city for family.' })).status === 409);
check('someone who has not joined yet cannot', (await diya.post('/resignations', { lastWorkingDay: day(30), reason: 'Changed my mind about joining.' })).status === 409);
check('a last day in the past is refused', !!(await aditi.post('/resignations', { lastWorkingDay: day(-3), reason: 'Moving to another city for family.' })).fields.lastWorkingDay);
check('a reason is needed', !!(await aditi.post('/resignations', { lastWorkingDay: day(45), reason: 'bye' })).fields.reason);
let r = await aditi.post('/resignations', { lastWorkingDay: day(45), reason: 'Moving to another city for family reasons.' });
const rid = r.data.id;
mine = (await aditi.get('/resignations/mine')).data;
check('the resignation is submitted', r.status === 201 && mine.current.status === 'SUBMITTED' && mine.current.can.withdraw && !mine.current.can.accept && !mine.canSubmit);
check('a second one is refused while the first is open', (await aditi.post('/resignations', { lastWorkingDay: day(50), reason: 'Sending it again to be sure.' })).status === 409);
check('it starts nothing by itself', sql(`select status from "Employee" where id = '${emp('Aditi Rao').id}'`) === 'ACTIVE' && Number(sql(`select count(*) from "TransitionCase" where "employeeId" = '${emp('Aditi Rao').id}' and type = 'OFFBOARDING'`)) === 0);
check('people operations and the manager are told', (await hr.get('/notifications?unread=true')).data.items.some((n) => n.title === 'Aditi Rao has resigned') && (await vikram.get('/notifications?unread=true')).data.items.some((n) => n.title === 'Aditi Rao has resigned'));
check('the reason is stored encrypted and kept out of the audit trail', Number(sql(`select count(*) from "Resignation" where "reasonEncrypted" like '%family%'`)) === 0 && Number(sql(`select count(*) from "ActivityLog" where action like 'resignation.%' and summary like '%family%'`)) === 0);

console.log('── Who can see and decide ──');
let list = (await vikram.get('/resignations')).data;
check('the manager sees it, with the reason, but cannot decide', list.items.length === 1 && list.items[0].reason.includes('family') && !list.canAccept && !list.items[0].can.accept);
check('a manager outside the reporting line sees nothing', (await priya.get('/resignations')).data.items.length === 0);
check('other employees see nothing', (await dev.get('/resignations')).data.items.length === 0 && (await payroll.get('/resignations')).data.items.length === 0);
check('a manager cannot accept it', (await vikram.post(`/resignations/${rid}/accept`, { lastWorkingDay: day(45) })).status === 403);
list = (await hr.get('/resignations')).data;
check('people operations see it and may accept', list.canAccept && list.items[0].can.accept && list.templates.length >= 1);
check('nobody else can withdraw it', (await hr.post(`/resignations/${rid}/withdraw`)).status === 404);

console.log('── Accepting ──');
r = await hr.post(`/resignations/${rid}/accept`, { lastWorkingDay: day(40), note: 'Agreed with the team to finish the release first.' });
const caseId = r.data?.transitionCaseId;
check('people operations accept it with the agreed last day', r.status === 200 && !!caseId, `${r.status} ${r.message}`);
const c = (await hr.get(`/transitions/${caseId}`)).data;
check('that drafts an offboarding, not yet approved', c.type === 'OFFBOARDING' && c.status === 'DRAFT' && c.targetDate.slice(0, 10) === day(40) && sql(`select "departureType" from "TransitionCase" where id = '${caseId}'`) === 'RESIGNATION');
check('the reason is not copied into the case', !JSON.stringify(c).includes('family'));
check('the employee is still active until the offboarding is approved', sql(`select status from "Employee" where id = '${emp('Aditi Rao').id}'`) === 'ACTIVE');
check('it cannot be accepted twice', (await admin.post(`/resignations/${rid}/accept`, { lastWorkingDay: day(40) })).status === 409);
mine = (await aditi.get('/resignations/mine')).data;
check('the employee sees it was accepted and can no longer withdraw', mine.current.status === 'ACCEPTED' && mine.current.agreedLastDay.slice(0, 10) === day(40) && mine.current.decidedBy === 'Ananya Krishnan' && !mine.current.can.withdraw && (await aditi.post(`/resignations/${rid}/withdraw`)).status === 409);
check('…and is told', (await aditi.get('/notifications?unread=true')).data.items.some((n) => n.title === 'Your resignation was accepted'));

r = await karthik.post('/resignations', { lastWorkingDay: day(60), reason: 'Starting my own consultancy next quarter.' });
const kid = r.data.id;
check('a resignation can be withdrawn before it is accepted', (await karthik.post(`/resignations/${kid}/withdraw`)).status === 200 && (await karthik.get('/resignations/mine')).data.current.status === 'WITHDRAWN' && (await karthik.get('/resignations/mine')).data.canSubmit);
check('a withdrawn one cannot be accepted', (await hr.post(`/resignations/${kid}/accept`, { lastWorkingDay: day(60) })).status === 409);
r = await hr.post('/resignations', { lastWorkingDay: day(60), reason: 'Relocating abroad with my partner.' });
check('nobody accepts their own resignation', (await hr.post(`/resignations/${r.data.id}/accept`, { lastWorkingDay: day(60) })).status === 403);
await hr.post(`/resignations/${r.data.id}/withdraw`);

console.log('── A departure needs People Operations ──');
const template = list.templates[0].id;
r = await vikram.post('/offboarding', { employeeId: emp('Sana Qureshi').id, lastWorkingDay: day(30), departureType: 'RESIGNATION', templateId: template });
const sid = r.data.id;
check('a manager can still start an offboarding for their team', r.status === 201);
check('…but cannot approve it', (await vikram.get(`/transitions/${sid}`)).data.permissions.activate === false && (await vikram.post(`/transitions/${sid}/activate`)).status === 403);
check('the manager submits it for approval', (await vikram.post(`/transitions/${sid}/submit`)).status === 200);
check('people operations approve it', (await hr.get(`/transitions/${sid}`)).data.permissions.activate === true && (await hr.post(`/transitions/${sid}/approve`)).status === 200 && sql(`select status from "Employee" where id = '${emp('Sana Qureshi').id}'`) === 'ON_NOTICE');
check('a manager can still approve an internal move', (await vikram.get('/transitions?type=INTERNAL')).status === 200);

console.log('── Login roles that no longer fit ──');
let users = (await admin.get('/settings/users')).data;
const user = (name, u = users) => u.find((x) => x.name === name);
check('each login shows how many people report to them', user('Vikram Desai').directReports >= 3 && user('Dev Malhotra').directReports === 0);
check('nothing is suggested while roles fit', users.every((u) => u.suggestion === null), users.filter((u) => u.suggestion).map((u) => u.name).join());
sql(`update "Employee" set "managerId" = '${emp('Dev Malhotra').id}' where id = '${emp('Isha Pillai').id}'`);
users = (await admin.get('/settings/users')).data;
check('someone who now leads people on an employee login is pointed out', user('Dev Malhotra', users).suggestion === 'MANAGER' && user('Dev Malhotra', users).directReports === 1);
check('nothing changed by itself', user('Dev Malhotra', users).systemRole === 'EMPLOYEE');
r = await admin.patch(`/settings/users/${user('Dev Malhotra', users).id}`, { systemRole: 'MANAGER' });
users = (await admin.get('/settings/users')).data;
check('the administrator makes the change, and the suggestion clears', r.status === 200 && user('Dev Malhotra', users).systemRole === 'MANAGER' && user('Dev Malhotra', users).suggestion === null);
sql(`update "Employee" set "managerId" = '${emp('Aditi Rao').id}' where id = '${emp('Isha Pillai').id}'`);
check('a manager login with nobody reporting to it is pointed out too', user('Dev Malhotra', (await admin.get('/settings/users')).data).suggestion === 'EMPLOYEE');

// Dev was signed out when his role changed, so another employee checks the modules.
console.log('── Module switches ──');
let me = (await karthik.get('/auth/me')).data;
check('everyone is told which modules are on', me.modules.performance === true && me.modules.payroll === true && Object.keys(me.modules).length === 9);
check('only an administrator can see or change them', (await hr.get('/settings/modules')).status === 403 && (await payroll.put('/settings/modules', me.modules)).status === 403);
const cat = (await admin.get('/settings/modules')).data;
check('the administrator sees the list and what depends on what', cat.catalogue.length === 9 && cat.catalogue.find((m) => m.key === 'timesheets').requires === 'projects' && cat.catalogue.find((m) => m.key === 'expenses').requires === 'payroll');
check('a module cannot stay on without the one it needs', !!(await admin.put('/settings/modules', { ...cat.modules, projects: false })).fields.timesheets && !!(await admin.put('/settings/modules', { ...cat.modules, payroll: false })).fields.expenses);
const goalsBefore = Number(sql('select count(*) from "Goal"'));
check('the modules work while on', (await karthik.get('/goals')).status === 200 && (await karthik.get('/helpdesk/mine')).status === 200);
r = await admin.put('/settings/modules', { ...cat.modules, performance: false, helpdesk: false });
check('an administrator switches two modules off', r.status === 200 && r.data.modules.performance === false && r.data.modules.helpdesk === false);
r = await karthik.get('/goals');
check('a module that is off answers not found, at once and for everyone', r.status === 404 && r.code === 'MODULE_OFF' && /switched off/.test(r.message) && (await karthik.get('/reviews/mine')).status === 404 && (await karthik.get('/helpdesk/mine')).status === 404 && (await admin.get('/goals')).status === 404 && (await hr.post('/goals', { title: 'x' })).status === 404);
check('other modules and the core are unaffected', (await karthik.get('/leave/me')).status === 200 && (await karthik.get('/payroll/me')).status === 200 && (await karthik.get('/dashboard')).status === 200 && (await hr.get('/settings/users')).status === 403);
check('the menu is told', (await karthik.get('/auth/me')).data.modules.performance === false);
check('nothing was deleted', Number(sql('select count(*) from "Goal"')) === goalsBefore);
r = await admin.put('/settings/modules', cat.modules);
check('switching back on brings everything back', r.status === 200 && (await karthik.get('/goals')).status === 200 && (await karthik.get('/helpdesk/mine')).status === 200);
check('the change is audited', Number(sql(`select count(*) from "ActivityLog" where action = 'settings.modules_updated' and summary like '%Performance off%'`)) === 1);

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
