/**
 * End-to-end check of the onboarding acceptance scenario against a running API
 * with demo data loaded:
 *
 *   npm run db:seed && npm run dev      (one terminal)
 *   npm run test:e2e                    (another)
 *
 * It creates one onboarding and cancels nothing, so re-seed afterwards.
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
  const call = async (method, path, body, form) => {
    const r = await fetch(BASE + path, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: form ?? (body ? JSON.stringify(body) : undefined) });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: r.status, data, message: data?.error?.message ?? '' };
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), put: (p, b) => call('PUT', p, b), patch: (p, b) => call('PATCH', p, b), del: (p) => call('DELETE', p), upload: (form) => call('POST', '/documents', null, form) };
}
const iso = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const stamp = Date.now().toString(36);

const hr = await login('ananya.krishnan');
const admin = await login('meera.nair');
const it = await login('karthik.iyer');
const sec = await login('nisha.verma');
const mgr = await login('aditi.rao');
const outsider = await login('arjun.kapoor'); // a manager of another team

// 1–2. HR creates the employee as part of a new onboarding.
const options = (await hr.get('/employees/options')).data;
const eng = options.departments.find((d) => d.name === 'Engineering');
const role = options.roles.find((r) => r.title === 'Software Engineer');
const aditi = options.people.find((p) => p.fullName === 'Aditi Rao');
const templates = (await hr.get('/templates?type=ONBOARDING')).data;
const email = `e2e.${stamp}@halcyon.example`;
const body = {
  newEmployee: { fullName: `E2E Joiner ${stamp}`, email, jobTitle: 'Backend Engineer', departmentId: eng.id, roleId: role.id, managerId: aditi.id, employmentType: 'FULL_TIME', location: 'Pune', workMode: 'HYBRID', joiningDate: iso(0), skills: [] },
  templateId: templates[0].id,
  requirements: role.requirements,
};
check('a manager from another team cannot create this onboarding', (await outsider.post('/onboarding', body)).status === 403);
const created = await hr.post('/onboarding', body);
check('3. HR creates an onboarding (draft) with a new employee', created.status === 201, created.message);
const id = created.data.id;
check('duplicate email is rejected', (await hr.post('/onboarding', body)).status === 400);

// 4–6. Workflow generated, owners assigned, persisted.
let c = (await hr.get(`/transitions/${id}`)).data;
check('4. workflow is generated from the template', c.status === 'DRAFT' && c.tasks.length === 19, `${c.tasks.length} tasks`);
const owner = (title) => c.tasks.find((t) => t.title === title);
check('5. tasks go to the right owners', owner('Create directory account').assignee?.name === 'Karthik Iyer' && owner('Review requested system access').assignee?.name === 'Nisha Verma' && owner('Assign a mentor').assignee?.name === 'Aditi Rao' && owner('Verify submitted documents').assignee?.name === 'Ananya Krishnan');
check('the new employee has no login yet, so their tasks are visibly unassigned', owner('Submit identity and employment documents').assignee === null);
check('requirements were copied from the role', c.requirements.length === role.requirements.length);
check('draft has no readiness yet', c.readiness === null);

// Draft editing: add, edit, reassign, remove; dependency loop rejected.
const extra = await hr.post(`/transitions/${id}/tasks`, { title: 'Order welcome kit', ownerRole: 'HR', assigneeId: owner('Verify submitted documents').assignee.id, dueDate: iso(-1), dependsOn: [] });
check('HR can add a task to the draft', extra.status === 201);
const account = owner('Create directory account');
const profile = owner('Complete employee profile');
const loop = await hr.put(`/tasks/${profile.id}`, { title: profile.title, ownerRole: 'HR', assigneeId: profile.assignee.id, dueDate: iso(-10), isCritical: true, dependsOn: [account.id] });
check('a dependency loop is rejected', loop.status === 400, loop.message);
check('HR can remove a draft task', (await hr.del(`/tasks/${extra.data.id}`)).status === 204);
// Hand the employee's own tasks to HR so the scenario can run without creating a login.
for (const t of c.tasks.filter((t) => t.ownerRole === 'EMPLOYEE')) {
  await hr.put(`/tasks/${t.id}`, { title: t.title, ownerRole: 'EMPLOYEE', assigneeId: profile.assignee.id, dueDate: t.dueDate.slice(0, 10), isCritical: t.isCritical, requiresEvidence: t.requiresEvidence || t.title.startsWith('Submit identity'), gate: t.gate?.kind ?? 'NONE', dependsOn: t.dependsOn.map((d) => d.id) });
}
check('IT cannot edit the workflow', [403, 404].includes((await it.put(`/tasks/${account.id}`, { title: 'x y z', ownerRole: 'IT', dueDate: iso(1), dependsOn: [] })).status));
check('a draft is not visible to task owners, so its tasks cannot be worked', (await it.post(`/tasks/${account.id}/status`, { action: 'start' })).status === 404 && (await it.get(`/transitions/${id}`)).status === 404);

// Submit → approve.
check('HR submits for approval', (await hr.post(`/transitions/${id}/submit`)).status === 200);
const adminNotes = (await admin.get('/notifications?unread=true')).data.items;
check('13. approver is notified', adminNotes.some((n) => n.type === 'APPROVAL_REQUIRED' && n.link === `/onboarding/${id}`));
check('admin approves and the workflow activates', (await admin.post(`/transitions/${id}/approve`)).status === 200);
check('13. task owners are notified on activation', (await it.get('/notifications?unread=true')).data.items.some((n) => n.type === 'TASK_ASSIGNED' && n.link === `/onboarding/${id}`));

// 7–8. Owners work their tasks; dependencies are enforced.
c = (await it.get(`/transitions/${id}`)).data;
check('7. IT can open the case through their tasks', c.tasks.length === 19 && c.permissions.manage === false);
check('8. a task cannot start before its dependency', (await it.post(`/tasks/${account.id}/status`, { action: 'start' })).status === 409);
check('8. …or be completed', (await it.post(`/tasks/${account.id}/status`, { action: 'complete' })).status === 409);
check('IT cannot touch a task that is not theirs', (await it.post(`/tasks/${profile.id}/status`, { action: 'complete' })).status === 403);
check('HR completes the profile task', (await hr.post(`/tasks/${profile.id}/status`, { action: 'complete' })).status === 200);
check('8. the dependent task can now be completed', (await it.post(`/tasks/${account.id}/status`, { action: 'complete' })).status === 200);

// 12. Evidence upload.
const docs = owner('Submit identity and employment documents');
check('a task that needs evidence cannot be completed without it', (await hr.post(`/tasks/${docs.id}/status`, { action: 'complete' })).status === 409);
const pdf = new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a])], { type: 'application/pdf' });
const form = (file, name) => { const f = new FormData(); f.append('taskId', docs.id); f.append('file', file, name); return f; };
check('12. a disguised file is rejected', (await hr.upload(form(new Blob(['<script>'], { type: 'application/pdf' }), 'id.pdf'))).status === 400);
check('12. an executable is rejected', (await hr.upload(form(new Blob(['MZ'], { type: 'application/x-msdownload' }), 'run.exe'))).status === 400);
const up = await hr.upload(form(pdf, '../../passport scan.pdf'));
check('12. a document uploads and its name is sanitised', up.status === 201 && up.data.name === 'passport scan.pdf', up.message);
check('12. another task owner on the same case cannot download it', (await it.get(`/documents/${up.data.id}/download`)).status === 404);
check('12. HR can download it', (await hr.get(`/documents/${up.data.id}/download`)).status === 200);
// Personal details: the same task is also tied to them. HR enters them on the joiner's behalf here.
let gated = await hr.post(`/tasks/${docs.id}/status`, { action: 'complete' });
check('with evidence attached, the task still waits for personal details', gated.status === 409 && gated.message.includes('still to be submitted'), gated.message);
const D_URL = `/employees/${c.employee.id}/details`;
const VD = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const VP = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
const aadhaar = ((eleven) => { let x = 0; [...eleven].reverse().forEach((ch, i) => { x = VD[x][VP[(i + 1) % 8][Number(ch)]]; }); return eleven + [0, 4, 3, 2, 1, 5, 6, 7, 8, 9][x]; })('34567890123');
const detailValues = {
  AADHAAR: { number: aadhaar },
  PAN: { number: 'ABCPE1234F' },
  BANK_ACCOUNT: { holderName: 'E2E Joiner', accountNumber: '50100111222333', ifsc: 'HDFC0001234', bankName: 'HDFC Bank' },
  ADDRESS: { current: '22 Baner Road, near the bus depot, Baner', city: 'Pune', state: 'Maharashtra', pincode: '411045' },
  PHONE: { mobile: '9845011111', emergencyName: 'A. Joiner', emergencyPhone: '9886011111' },
};
for (const [kind, values] of Object.entries(detailValues)) {
  const saved = await hr.put(`${D_URL}/${kind}`, values);
  if (kind !== 'PHONE') { const f = new FormData(); f.append('employeeDetailId', saved.data.id); f.append('file', pdf, `${kind.toLowerCase()}.pdf`); await hr.upload(f); }
}
check('personal details are entered with proof', (await hr.get(D_URL)).data.summary.submitted === 5);
check('the evidence task can now be completed', (await hr.post(`/tasks/${docs.id}/status`, { action: 'complete' })).status === 200);
gated = await hr.post(`/tasks/${owner('Verify submitted documents').id}/status`, { action: 'complete' });
check('verification cannot be ticked off before the details are verified', gated.status === 409 && gated.message.includes('not been verified'), gated.message);
for (const i of (await hr.get(D_URL)).data.items) await hr.post(`/details/${i.id}/verify`);
check('HR verifies the details', (await hr.get(D_URL)).data.summary.verified === 5);

// 9–10. Readiness and blockers.
const laptop = owner('Prepare and ship laptop');
const blocked = await it.post(`/tasks/${laptop.id}/status`, { action: 'block', reason: 'Supplier is out of stock until next week.' });
check('9. readiness is recalculated after a task change', blocked.data?.readiness?.status === 'BLOCKED');
c = (await hr.get(`/transitions/${id}`)).data;
check('10. the blocker is visible with its reason and owner', c.readiness.blockers.some((b) => b.taskTitle === laptop.title && b.reason.includes('out of stock') && b.responsible === 'Karthik Iyer'));
check('13. the manager is told the onboarding is blocked', (await mgr.get('/notifications?unread=true')).data.items.some((n) => n.type === 'TRANSITION_BLOCKED' && n.link === `/onboarding/${id}`));
check('a blocked onboarding cannot be completed', (await hr.post(`/transitions/${id}/complete`)).status === 409);
await it.post(`/tasks/${laptop.id}/status`, { action: 'unblock' });

// Everyone finishes their critical tasks, in dependency order.
const actors = { 'Karthik Iyer': it, 'Nisha Verma': sec, 'Aditi Rao': mgr, 'Ananya Krishnan': hr };
for (let pass = 0; pass < 6; pass++) {
  c = (await hr.get(`/transitions/${id}`)).data;
  for (const t of c.tasks.filter((t) => t.isCritical && t.status !== 'COMPLETED' && t.waitingOn.length === 0)) {
    await actors[t.assignee.name].post(`/tasks/${t.id}/status`, { action: 'complete' });
  }
}
c = (await hr.get(`/transitions/${id}`)).data;
check('9. all critical tasks done → READY while optional tasks remain', c.readiness.status === 'READY' && c.readiness.score < 100, `score ${c.readiness.score}`);

// 14. Dashboard reflects the case.
const dash = (await hr.get('/dashboard')).data;
check('14. dashboard shows the new case as ready', dash.readiness.cases.some((x) => x.id === id && x.status === 'READY'));

// 11. Employee portal (seeded joiner with a login).
const joiner = await login('diya.banerjee');
const portal = (await joiner.get('/portal')).data;
check('11. the employee portal returns only their own onboarding', portal.onboarding?.employee.fullName === 'Diya Banerjee' && portal.onboarding.tasks.every((t) => t.title) && portal.onboarding.mentor?.fullName === 'Isha Pillai' && portal.content.faqs.length > 0);
check('11. the employee cannot open someone else\'s case', (await joiner.get(`/transitions/${id}`)).status === 404);
const myTask = portal.onboarding.tasks.find((t) => t.status === 'PENDING' && t.waitingOn.length === 0 && !t.requiresEvidence);
check('11. the employee can complete their own task', !!myTask && (await joiner.post(`/tasks/${myTask.id}/status`, { action: 'complete' })).status === 200);

// Complete, then history.
check('HR completes the onboarding', (await hr.post(`/transitions/${id}/complete`)).status === 200);
c = (await hr.get(`/transitions/${id}`)).data;
check('optional open tasks were closed as skipped, not silently dropped', c.status === 'COMPLETED' && c.tasks.every((t) => ['COMPLETED', 'SKIPPED'].includes(t.status)));
const emp = (await hr.get(`/employees/${c.employee.id}`)).data;
check('the employee is now Active', emp.status === 'ACTIVE');
check('15. history is preserved on the case and the employee', c.activity.length >= 10 && emp.transitions.some((t) => t.id === id && t.status === 'COMPLETED') && emp.documents.length === 1);
check('a completed case can no longer be changed', (await hr.post(`/transitions/${id}/cancel`, { reason: 'too late' })).status === 409);

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
