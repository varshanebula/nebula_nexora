/**
 * End-to-end check of the offboarding acceptance scenario and an internal move,
 * against a running API with freshly seeded demo data. Re-seed afterwards.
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
  const call = async (method, path, body) => {
    const r = await fetch(BASE + path, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: r.status, data, message: data?.error?.message ?? '' };
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), put: (p, b) => call('PUT', p, b) };
}
const today = new Date().toISOString().slice(0, 10);
const hr = await login('ananya.krishnan');
const admin = await login('meera.nair');
const it = await login('karthik.iyer');
const sec = await login('nisha.verma');
const vikram = await login('vikram.desai'); // Sana's manager
const aditi = await login('aditi.rao'); // successor, and Isha's manager
const outsider = await login('arjun.kapoor');

const find = async (q) => (await hr.get(`/employees?q=${encodeURIComponent(q)}`)).data.items[0];
const sana = await find('Sana Qureshi');
const aditiEmp = await find('Aditi Rao');
const templates = (await hr.get('/templates')).data;
const offTpl = templates.find((t) => t.transitionType === 'OFFBOARDING');
const intTpl = templates.find((t) => t.transitionType === 'INTERNAL');

console.log('── Offboarding ──');
// 1–2. Initiate; responsibilities, access and assets are identified from records.
const preview = (await hr.get(`/offboarding/preview/${sana.id}`)).data;
check('2. impact preview identifies responsibilities, access and assets', preview.summary.responsibilities === 1 && preview.summary.access >= 6 && preview.summary.assets === 1, JSON.stringify(preview.summary));
check('missing information is labelled, not invented', preview.notTracked.some((n) => n.includes('Customer and stakeholder')));
check('a manager outside the reporting line cannot preview', (await outsider.get(`/offboarding/preview/${sana.id}`)).status === 404);
const body = { employeeId: sana.id, lastWorkingDay: today, departureType: 'RESIGNATION', templateId: offTpl.id };
const created = await hr.post('/offboarding', body);
check('1. HR initiates the departure (draft)', created.status === 201, created.message);
const id = created.data.id;
check('a second offboarding for the same person is refused', (await hr.post('/offboarding', body)).status === 409);
let c = (await hr.get(`/transitions/${id}`)).data;
check('3. handover items are created for each responsibility', c.responsibilities.length === 1 && c.responsibilities[0].transferPlan === 'UNDECIDED');
check('7. every active access entry is put under review', c.access.grants.length === preview.summary.access && c.access.grants.every((g) => g.decision === null));
check('8. assets are tracked on the case', c.assets.items.length === 1 && c.assets.items[0].status === 'ASSIGNED');
check('9. open items are counted', c.impact.withoutPlan === 1 && c.impact.accessUndecided === c.access.grants.length && c.impact.assetsOutstanding === 1);
check('other task owners cannot see the draft', (await it.get(`/transitions/${id}`)).status === 404);
check('profile is unchanged while it is a draft', (await hr.get(`/employees/${sana.id}`)).data.status === 'ACTIVE');
check('activation', (await admin.post(`/transitions/${id}/activate`)).status === 200);
check('on activation the employee is on notice with a last day', (await hr.get(`/employees/${sana.id}`)).data.status === 'ON_NOTICE');

const task = (title) => c.tasks.find((t) => t.title.startsWith(title));
const complete = (actor, t) => actor.post(`/tasks/${t.id}/status`, { action: 'complete' });
const resp = c.responsibilities[0];
check('HR confirms departure details', (await complete(hr, task('Confirm departure'))).status === 200);

// 5. Successors.
let r = await complete(vikram, task('Identify responsibilities'));
check('9. the plan task cannot be ticked off while a responsibility has no plan', r.status === 409 && r.message.includes('needs a plan'), r.message);
const sugg = (await vikram.get(`/responsibilities/${resp.id}/suggestions`)).data;
check('successor suggestions come with reasons and assign nothing', sugg.suggestions.length > 0 && sugg.suggestions[0].reasons.length > 0 && (await hr.get(`/responsibilities/${resp.id}`)).data.successors.length === 0);
check('the person leaving cannot be their own successor', (await vikram.put(`/responsibilities/${resp.id}/plan`, { transferPlan: 'TRANSFER', successorIds: [sana.id] })).status === 400);
check('a transfer needs exactly one person', (await vikram.put(`/responsibilities/${resp.id}/plan`, { transferPlan: 'TRANSFER', successorIds: [] })).status === 400);
check('another manager cannot plan it', (await outsider.put(`/responsibilities/${resp.id}/plan`, { transferPlan: 'UNASSIGNED', successorIds: [] })).status === 404);
check('5. the manager assigns a successor', (await vikram.put(`/responsibilities/${resp.id}/plan`, { transferPlan: 'TRANSFER', successorIds: [aditiEmp.id] })).status === 200);
check('the successor is notified', (await aditi.get('/notifications?unread=true')).data.items.some((n) => n.type === 'RESPONSIBILITY_REASSIGNED'));
check('the plan task can now be completed', (await complete(vikram, task('Identify responsibilities'))).status === 200);
check('ownership has NOT moved yet', (await hr.get(`/responsibilities/${resp.id}`)).data.owner.id === sana.id);

// 4. Knowledge capture task (the capture workspace itself is Phase 6).
check('4. knowledge capture task is completed', (await complete(hr, task('Capture knowledge'))).status === 200);

// 6. Validation.
c = (await hr.get(`/transitions/${id}`)).data;
const validateTask = task('Validate handover');
check('the successor task was assigned to the successor', validateTask.assignee?.name === 'Aditi Rao');
r = await complete(aditi, validateTask);
check('6. handover cannot be signed off before it is validated', r.status === 409 && r.message.includes('not been validated'), r.message);
check('validation is refused before the handover is marked done', (await aditi.post(`/responsibilities/${resp.id}/validate`)).status === 409);
check('handover is marked done', (await hr.post(`/responsibilities/${resp.id}/handover`)).status === 200);
check('validating on someone else\'s behalf needs a reason', (await hr.post(`/responsibilities/${resp.id}/validate`)).status === 400);
check('6. the successor validates', (await aditi.post(`/responsibilities/${resp.id}/validate`)).status === 200);
const moved = (await hr.get(`/responsibilities/${resp.id}`)).data;
check('ownership moves only on validation', moved.owner.id === aditiEmp.id && moved.validationStatus === 'VALIDATED');
check('the validation task can now be completed', (await complete(aditi, validateTask)).status === 200);

// 7. Access review with separation of duties.
const grants = c.access.grants;
r = await complete(sec, task('Review access'));
check('7. access review cannot be ticked off with undecided entries', r.status === 409 && r.message.includes('no decision'), r.message);
check('IT cannot confirm a revocation nobody decided', (await it.post(`/access/${grants[0].id}/confirm`)).status === 409);
check('IT cannot make the review decision', (await it.post(`/access/${grants[0].id}/decision`, { decision: 'REVOKE' })).status === 403);
check('retaining access needs a justification', (await sec.post(`/access/${grants[0].id}/decision`, { decision: 'RETAIN' })).status === 400);
check('security retains one entry with a reason', (await sec.post(`/access/${grants[0].id}/decision`, { decision: 'RETAIN', note: 'Legal hold on mailbox until the audit closes.' })).status === 200);
check('admin decides one entry', (await admin.post(`/access/${grants[1].id}/decision`, { decision: 'REVOKE' })).status === 200);
check('…and cannot confirm their own decision', (await admin.post(`/access/${grants[1].id}/confirm`)).status === 403);
for (const g of grants.slice(2)) await sec.post(`/access/${g.id}/decision`, { decision: 'REVOKE' });
check('the review task can now be completed', (await complete(sec, task('Review access'))).status === 200);
r = await complete(it, task('Revoke access'));
check('7. revocation cannot be ticked off until each change is confirmed', r.status === 409 && r.message.includes('not been confirmed'), r.message);
for (const g of grants.slice(1)) await it.post(`/access/${g.id}/confirm`);
check('IT confirms each revocation, then completes the task', (await complete(it, task('Revoke access'))).status === 200);
const access = (await hr.get(`/employees/${sana.id}/access`)).data.grants;
check('records match: revoked entries are revoked, the retained one stays active', access.filter((g) => g.status === 'REVOKED').length === grants.length - 1 && access.filter((g) => g.status === 'ACTIVE').length === 1);

// 8. Assets.
r = await complete(it, task('Recover laptop'));
check('8. asset recovery cannot be ticked off while an asset is out', r.status === 409 && r.message.includes('not been returned'), r.message);
check('a blocked offboarding cannot be completed', (await hr.post(`/transitions/${id}/complete`)).status === 409);
check('IT verifies the asset return', (await it.post(`/assets/${c.assets.items[0].id}/return`, { note: 'Good condition.' })).status === 200);
check('the asset task can now be completed', (await complete(it, task('Recover laptop'))).status === 200);

// 10–11. Complete.
c = (await hr.get(`/transitions/${id}`)).data;
check('9. all critical requirements met → ready', c.readiness.status === 'READY', c.readiness.status);
check('10. departure is completed', (await hr.post(`/transitions/${id}/complete`)).status === 200);
const gone = (await hr.get(`/employees/${sana.id}`)).data;
check('the employee is marked departed', gone.status === 'DEPARTED');
c = (await hr.get(`/transitions/${id}`)).data;
check('11. history is preserved', c.status === 'COMPLETED' && c.activity.length >= 20 && gone.transitions.some((t) => t.id === id) && gone.activity.length > 0);

console.log('── Internal move ──');
const isha = await find('Isha Pillai');
const senior = (await hr.get('/employees/options')).data.roles.find((x) => x.title === 'Senior Software Engineer');
const proposed = { employeeId: isha.id, toRoleId: senior.id, toJobTitle: 'Senior Frontend Engineer' };
const p = (await hr.post('/internal-transitions/preview', proposed)).data;
check('impact preview: current vs proposed, access to add, training', p.changes.length === 2 && p.access.toAdd.includes('PagerDuty') && p.access.toAdd.includes('AWS (production read)') && p.training.includes('Incident response'), JSON.stringify({ changes: p.changes.length, add: p.access.toAdd, training: p.training }));
check('a move that changes nothing is refused', (await hr.post('/internal-transitions', { employeeId: isha.id, internalKind: 'PROMOTION', effectiveDate: today, templateId: intTpl.id })).status === 400);
const move = await hr.post('/internal-transitions', { ...proposed, internalKind: 'PROMOTION', effectiveDate: today, templateId: intTpl.id });
check('HR drafts the move', move.status === 201, move.message);
const mid = move.data.id;
await admin.post(`/transitions/${mid}/activate`);
let m = (await hr.get(`/transitions/${mid}`)).data;
check('new access is proposed, not granted', m.access.grants.length === 2 && m.access.grants.every((g) => g.status === 'PENDING_GRANT'));
check('the profile does not change on approval', (await hr.get(`/employees/${isha.id}`)).data.jobTitle === 'Frontend Engineer');
const pager = m.access.grants.find((g) => g.system === 'PagerDuty');
const aws = m.access.grants.find((g) => g.system !== 'PagerDuty');
await sec.post(`/access/${pager.id}/decision`, { decision: 'GRANT' });
check('denying access needs a reason', (await sec.post(`/access/${aws.id}/decision`, { decision: 'DENY' })).status === 400);
await sec.post(`/access/${aws.id}/decision`, { decision: 'DENY', note: 'Production read is granted after the on-call shadowing period.' });
await it.post(`/access/${pager.id}/confirm`);
await it.post(`/access/${aws.id}/confirm`);
const actors = { 'Karthik Iyer': it, 'Nisha Verma': sec, 'Aditi Rao': aditi, 'Ananya Krishnan': hr };
for (let pass = 0; pass < 4; pass++) {
  m = (await hr.get(`/transitions/${mid}`)).data;
  for (const t of m.tasks.filter((t) => t.isCritical && t.status !== 'COMPLETED' && t.waitingOn.length === 0)) await (actors[t.assignee?.name] ?? hr).post(`/tasks/${t.id}/status`, { action: 'complete' });
}
r = await hr.post(`/transitions/${mid}/complete`);
check('the move is completed', r.status === 200, r.message);
const after = (await hr.get(`/employees/${isha.id}`)).data;
check('the profile is updated on completion', after.jobTitle === 'Senior Frontend Engineer' && after.role.title === 'Senior Software Engineer');
const ishaAccess = (await hr.get(`/employees/${isha.id}/access`)).data.grants;
check('granted access is active, denied access is recorded as denied', ishaAccess.find((g) => g.system === 'PagerDuty').status === 'ACTIVE' && ishaAccess.find((g) => g.system === 'AWS (production read)').status === 'DENIED');

// Cancelling releases everything it put under review.
const neel = await find('Neel Joshi');
const dept = (await hr.get('/employees/options')).data.departments.find((d) => d.name === 'Sales');
const cancelMe = await hr.post('/internal-transitions', { employeeId: neel.id, toDepartmentId: dept.id, internalKind: 'DEPARTMENT_CHANGE', effectiveDate: today, templateId: intTpl.id });
const before = (await hr.get(`/transitions/${cancelMe.data.id}`)).data;
await hr.post(`/transitions/${cancelMe.data.id}/cancel`, { reason: 'Role was filled externally.' });
const neelAccess = (await hr.get(`/employees/${neel.id}/access`)).data.grants;
check('cancelling removes proposed access and releases reviewed access', before.access.grants.length > 0 && neelAccess.every((g) => g.status === 'ACTIVE' && g.transitionCaseId === null));

console.log('── A departure being prepared stays private ──');
const vik = await find('Vikram Desai');
const priv = await hr.post('/offboarding', { employeeId: vik.id, lastWorkingDay: today, departureType: 'TERMINATION', templateId: offTpl.id });
check('HR drafts a departure for someone who has a login', priv.status === 201, priv.message);
check('the person it is about cannot open the draft', (await vikram.get(`/transitions/${priv.data.id}`)).status === 404);
check('…does not see it in their list of cases', !(await vikram.get('/transitions?type=OFFBOARDING&status=all')).data.items.some((x) => x.id === priv.data.id));
check('…or in their dashboard activity', !(await vikram.get('/dashboard')).data.activity.some((a) => a.summary.includes('offboarding for Vikram')));
const own = (await vikram.get(`/employees/${vik.id}`)).data;
check('…or in their own profile history', !own.activity.some((a) => a.summary.includes('offboarding for Vikram')) && !own.transitions.some((t) => t.id === priv.data.id) && own.status === 'ACTIVE');
check('HR still sees it', (await hr.get(`/transitions/${priv.data.id}`)).status === 200);
await hr.post(`/transitions/${priv.data.id}/cancel`, { reason: 'Test clean-up.' });

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
