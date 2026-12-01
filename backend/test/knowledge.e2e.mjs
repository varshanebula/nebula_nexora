/**
 * End-to-end check of knowledge capture and validation, the employee's own
 * offboarding view, and encrypted file storage with preview.
 * Needs the API running with freshly seeded demo data. Re-seed afterwards.
 */
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.API_URL ?? 'http://127.0.0.1:4000/api';
const PASSWORD = process.env.SEED_PASSWORD ?? 'Nexora@2026';
const STORAGE = process.env.STORAGE_DIR ?? path.join(import.meta.dirname, '..', 'storage');
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};
async function login(name) {
  const res = await fetch(`${BASE}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `${name}@halcyon.example`, password: PASSWORD }) });
  if (!res.ok) throw new Error(`login failed for ${name}`);
  const cookie = res.headers.getSetCookie()[0].split(';')[0];
  const call = async (method, p, body, form) => {
    const r = await fetch(BASE + p, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: form ?? (body ? JSON.stringify(body) : undefined) });
    const buf = Buffer.from(await r.arrayBuffer());
    let data = null;
    try { data = JSON.parse(buf.toString('utf8')); } catch { data = null; }
    return { status: r.status, data, buf, headers: r.headers, message: data?.error?.message ?? '', fields: data?.error?.details?.fields ?? {} };
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), put: (p, b) => call('PUT', p, b), del: (p) => call('DELETE', p), upload: (form) => call('POST', '/documents', null, form) };
}

const hr = await login('ananya.krishnan');
const dev = await login('dev.malhotra'); // leaving; owns the knowledge
const aditi = await login('aditi.rao'); // successor
const vikram = await login('vikram.desai'); // Dev's manager
const outsider = await login('arjun.kapoor');
const diya = await login('diya.banerjee');
const find = async (q) => (await hr.get(`/employees?q=${encodeURIComponent(q)}`)).data.items[0];
const aditiEmp = await find('Aditi Rao');

console.log('── The employee\'s own offboarding view ──');
let mine = (await dev.get('/portal/transition')).data.transition;
check('a departing employee sees their own offboarding', mine?.type === 'OFFBOARDING' && mine.daysToTarget === 9);
check('…with what they must hand over, return and document', mine.responsibilities.length === 4 && mine.assets.length === 3 && mine.knowledge.length === 3 && mine.tasks.some((t) => t.title.startsWith('Capture knowledge')));
check('they can mark their own planned handovers as done, but cannot plan them', mine.responsibilities.some((r) => r.can.handOver) && mine.responsibilities.every((r) => !r.can.plan));
const captureTask = mine.tasks.find((t) => t.title.startsWith('Capture knowledge'));
check('the capture task says what is still missing', captureTask.gate && !captureTask.gate.ok && captureTask.gate.message.length > 10, captureTask.gate?.message);
check('someone not moving or leaving has nothing here', (await diya.get('/portal/transition')).data.transition === null);

console.log('── Capture ──');
const options = (await dev.get('/knowledge/options')).data;
check('capture offers the twelve questions and their responsibilities', options.questions.length === 12 && options.responsibilities.length === 4);
const target = options.responsibilities.find((r) => r.name === 'Production deployment approvals');
const answers = {
  whatItDoes: 'I am the final approver for production releases of the payments services. Nothing ships without this check.',
  whyRequired: 'A bad payments release can double-charge customers, so a second pair of eyes reviews every release.',
  systems: 'GitHub, ArgoCD, PagerDuty',
  howItWorks: 'Review the release notes and the diff since the last tag.\nConfirm the staging checks passed.\nApprove the sync in ArgoCD.\nWatch error rates for fifteen minutes.',
  triggers: 'A release tag is pushed by any payments engineer.',
  dependencies: 'ArgoCD access\nPagerDuty schedule',
  commonFailures: 'Migrations not marked backward compatible\nRelease cut on a Friday afternoon',
  howDetect: 'Error-rate and settlement-lag alerts in the payments dashboard.',
  howRecover: 'Roll back to the previous ArgoCD revision.',
  undocumented: 'Which merchants need a heads-up before a release.',
  successorShouldKnow: 'Never approve during the nightly settlement window.',
};
let r = await dev.post('/knowledge', { title: 'How production releases are approved', type: 'DEPLOYMENT_PROCEDURE', responsibilityId: target.id, successorId: aditiEmp.id, answers: { whatItDoes: 'short' } });
check('thin answers are sent back question by question', r.status === 400 && !!r.fields['answers.whatItDoes'] && !!r.fields['answers.howItWorks'], JSON.stringify(r.fields));
r = await dev.post('/knowledge', { title: 'How production releases are approved', type: 'DEPLOYMENT_PROCEDURE', responsibilityId: target.id, successorId: aditiEmp.id, answers });
check('the owner captures their knowledge', r.status === 201, r.message);
const id = r.data.id;
let k = (await dev.get(`/knowledge/${id}`)).data;
check('it starts as Captured, linked to the responsibility and the departure', k.status === 'CAPTURED' && k.responsibility.name === target.name && k.transition?.type === 'OFFBOARDING' && k.successor.fullName === 'Aditi Rao');
check('someone outside cannot see it', (await outsider.get(`/knowledge/${id}`)).status === 404);
check('an employee cannot capture on someone else\'s behalf', (await diya.post('/knowledge', { title: 'Someone else\'s knowledge', type: 'PROJECT', ownerId: aditiEmp.id, answers })).status === 403);

console.log('── Structure and owner approval ──');
check('the successor cannot structure or approve it', (await aditi.post(`/knowledge/${id}/structure`)).status === 403 && (await aditi.post(`/knowledge/${id}/approve`)).status === 409);
check('it cannot be approved before it is structured', (await dev.post(`/knowledge/${id}/approve`)).status === 409);
r = await dev.post(`/knowledge/${id}/structure`);
// Done by the AI provider when one is switched on, otherwise by the built-in rules.
const aiOn = (await dev.get('/ai/status')).data.enabled;
check('answers are arranged into documentation', r.status === 200 && r.data.generatedBy === (aiOn ? 'ai' : 'rules'), `generatedBy ${r.data?.generatedBy}`);
k = (await dev.get(`/knowledge/${id}`)).data;
check('the document has real sections built only from the answers', k.status === 'STRUCTURED' && k.content.procedure.length === 4 && k.content.relatedSystems.join() === 'GitHub,ArgoCD,PagerDuty' && k.content.commonIssues.length === 2 && k.content.recovery.includes('Roll back'));
check('a section the owner did not cover is reported as empty, not filled in', Array.isArray(r.data.emptySections) && !JSON.stringify(k.content).includes('undefined'));
r = await dev.put(`/knowledge/${id}/content`, { ...k.content, summary: '' });
check('the document needs a summary', r.status === 400);
r = await dev.put(`/knowledge/${id}/content`, { ...k.content, summary: 'Final approval of every production release of the payments services.' });
check('the owner can edit the document', r.status === 200);
check('the manager cannot approve on the owner\'s behalf', (await vikram.post(`/knowledge/${id}/approve`)).status === 403);
check('the owner approves', (await dev.post(`/knowledge/${id}/approve`)).status === 200);
check('the successor is asked to validate', (await aditi.get('/notifications?unread=true')).data.items.some((n) => n.type === 'KNOWLEDGE_VALIDATION_REQUIRED' && n.link === `/knowledge/${id}`));
check('an approved document can no longer be edited', (await dev.put(`/knowledge/${id}/content`, k.content)).status === 409);

console.log('── Successor validation ──');
check('the owner cannot validate their own knowledge', (await dev.post(`/knowledge/${id}/validate`)).status === 403);
check('the manager cannot validate for the successor', (await vikram.post(`/knowledge/${id}/validate`)).status === 403);
check('it cannot be confirmed before the successor validates', (await vikram.post(`/knowledge/${id}/confirm`)).status === 409);
check('sending back needs a question', (await aditi.post(`/knowledge/${id}/return`, { note: '' })).status === 400);
check('the successor sends it back with questions', (await aditi.post(`/knowledge/${id}/return`, { note: 'Which merchants need a heads-up? That part is still missing.' })).status === 200);
k = (await dev.get(`/knowledge/${id}`)).data;
check('it returns to the owner with the question shown', k.status === 'STRUCTURED' && k.reviewNote.includes('Which merchants') && k.can.editContent);
check('the owner is notified', (await dev.get('/notifications?unread=true')).data.items.some((n) => n.title.includes('has questions')));
await dev.put(`/knowledge/${id}/content`, { ...k.content, gaps: 'Merchants needing notice: Orbit Retail and Nova Foods, 24 hours ahead.' });
await dev.post(`/knowledge/${id}/approve`);
check('the successor validates', (await aditi.post(`/knowledge/${id}/validate`)).status === 200);
check('the manager is asked to confirm', (await vikram.get('/notifications?unread=true')).data.items.some((n) => n.title.includes('Please confirm')));

console.log('── Manager confirmation ──');
check('the successor cannot confirm', (await aditi.post(`/knowledge/${id}/confirm`)).status === 403);
check('the owner cannot confirm', (await dev.post(`/knowledge/${id}/confirm`)).status === 403);
check('the owner\'s manager confirms', (await vikram.post(`/knowledge/${id}/confirm`)).status === 200);
k = (await hr.get(`/knowledge/${id}`)).data;
check('only now is it Verified, with every step attributed', k.status === 'VERIFIED' && k.verifiedBy === 'Vikram Desai' && k.steps.every((s) => s.done) && !!k.ownerApprovedAt && !!k.successorValidatedAt);
check('verified knowledge cannot be changed or deleted', (await dev.put(`/knowledge/${id}`, { title: k.title, type: k.type, answers })).status === 409 && (await hr.del(`/knowledge/${id}`)).status === 409);
const list = (await aditi.get('/knowledge?view=to_validate')).data;
check('lists answer "what is waiting for me"', list.items.length === 0 && (await dev.get('/knowledge?view=mine')).data.items.length === 4);

console.log('── Knowledge is tied to the departure ──');
mine = (await dev.get('/portal/transition')).data.transition;
let gate = mine.tasks.find((t) => t.title.startsWith('Capture knowledge')).gate;
check('drafts still block the capture task', !gate.ok && gate.message.includes('no approved knowledge'), gate.message);
// Dev finishes the two seeded items: one only captured, one structured.
const drafts = mine.knowledge.filter((x) => x.needsAttention);
for (const d of drafts) {
  if (d.status === 'CAPTURED') await dev.post(`/knowledge/${d.id}/structure`);
  const res = await dev.post(`/knowledge/${d.id}/approve`);
  if (res.status !== 200) console.log('   approve failed:', d.title, res.message);
}
gate = (await dev.get('/portal/transition')).data.transition.tasks.find((t) => t.title.startsWith('Capture knowledge')).gate;
check('once everything is approved the capture condition is met', gate.ok, gate.message);
const caseId = mine.id;
const validateGate = (await hr.get(`/transitions/${caseId}`)).data.tasks.find((t) => t.title.startsWith('Validate handover')).gate;
check('handover validation also waits for the successor to validate the knowledge', !validateGate.ok);

console.log('── Encrypted files and preview ──');
const pdfBytes = Buffer.from('%PDF-1.4\n% plain marker 7c1f\n');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const form = (bytes, type, name) => { const f = new FormData(); f.append('transitionCaseId', caseId); f.append('file', new Blob([bytes], { type }), name); return f; };
const before = new Set(fs.readdirSync(STORAGE, { recursive: true }).map(String));
const up = await dev.upload(form(pdfBytes, 'application/pdf', 'handover-notes.pdf'));
check('an employee can submit a document on their own transition', up.status === 201, up.message);
const added = fs.readdirSync(STORAGE, { recursive: true }).map(String).filter((f) => !before.has(f) && fs.statSync(path.join(STORAGE, f)).isFile());
const onDisk = added.length === 1 ? fs.readFileSync(path.join(STORAGE, added[0])) : Buffer.alloc(0);
check('the file on disk is encrypted, not the original bytes', added.length === 1 && onDisk.subarray(0, 4).toString() === 'NXE1' && !onDisk.includes('plain marker 7c1f') && !onDisk.includes('%PDF'));
const down = await dev.get(`/documents/${up.data.id}/download`);
check('downloading returns the original file', down.status === 200 && down.buf.equals(pdfBytes));
const preview = await hr.get(`/documents/${up.data.id}/preview`);
check('preview returns it for in-app viewing, locked down', preview.status === 200 && preview.buf.equals(pdfBytes) && preview.headers.get('content-type') === 'application/pdf' && preview.headers.get('content-security-policy').includes('sandbox') && preview.headers.get('cache-control').includes('no-store'));
const img = await dev.upload(form(png, 'image/png', 'whiteboard.png'));
check('photos can be previewed too', (await dev.get(`/documents/${img.data.id}/preview`)).headers.get('content-type') === 'image/png');
const txt = await dev.upload(form(Buffer.from('notes'), 'text/plain', 'notes.txt'));
check('other file types are download-only', (await dev.get(`/documents/${txt.data.id}/preview`)).status === 400);
check('someone without access cannot preview', (await outsider.get(`/documents/${up.data.id}/preview`)).status === 404);
check('views and downloads stay out of the activity feed', !(await hr.get(`/transitions/${caseId}`)).data.activity.some((a) => /viewed|downloaded/.test(a.summary)));

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
