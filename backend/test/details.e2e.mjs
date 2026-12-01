/**
 * End-to-end check of portal invitations and personal details (Aadhaar, PAN,
 * bank, address, phone): submission, proof, verification, masking and privacy.
 * Needs the API running with freshly seeded demo data. Re-seed afterwards.
 */
const BASE = process.env.API_URL ?? 'http://127.0.0.1:4000/api';
const PASSWORD = process.env.SEED_PASSWORD ?? 'Nexora@2026';
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};
function client(cookie = '') {
  const call = async (method, path, body, form) => {
    const r = await fetch(BASE + path, { method, headers: { ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: form ?? (body ? JSON.stringify(body) : undefined) });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: r.status, data, message: data?.error?.message ?? '', fields: data?.error?.details?.fields ?? {}, setCookie: r.headers.getSetCookie()[0]?.split(';')[0] };
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), put: (p, b) => call('PUT', p, b), upload: (form) => call('POST', '/documents', null, form) };
}
async function login(name) {
  const res = await client().post('/auth/login', { email: `${name}@halcyon.example`, password: PASSWORD });
  if (res.status !== 200) throw new Error(`login failed for ${name}`);
  return client(res.setCookie);
}

// A valid Aadhaar-style number: 11 digits plus a Verhoeff check digit.
const D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
const INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9];
const withCheckDigit = (eleven) => { let c = 0; [...eleven].reverse().forEach((ch, i) => { c = D[c][P[(i + 1) % 8][Number(ch)]]; }); return eleven + INV[c]; };
const aadhaar = withCheckDigit('23456789012');
const wrongAadhaar = aadhaar.slice(0, 11) + ((Number(aadhaar[11]) + 1) % 10);

const pdf = () => new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a])], { type: 'application/pdf' });
const proof = (detailId, name = 'proof.pdf', blob = pdf()) => { const f = new FormData(); f.append('employeeDetailId', detailId); f.append('file', blob, name); return f; };

const hr = await login('ananya.krishnan');
const manager = await login('arjun.kapoor'); // Kabir's manager
const it = await login('karthik.iyer');
const kabirEmp = (await hr.get('/employees?q=Kabir%20Anand')).data.items[0];
const diyaEmp = (await hr.get('/employees?q=Diya%20Banerjee')).data.items[0];
const kabirCase = (await hr.get('/transitions?type=ONBOARDING&q=Kabir')).data.items[0];

console.log('── Invitation ──');
check('a manager cannot invite (needs HR)', (await manager.post(`/employees/${kabirEmp.id}/invite`)).status === 403);
const invite = await hr.post(`/employees/${kabirEmp.id}/invite`);
check('HR creates an invitation link', invite.status === 200 && invite.data.link.includes('/invite/'), invite.message);
const first = invite.data.link.split('/invite/')[1];
const invite2 = await hr.post(`/employees/${kabirEmp.id}/invite`);
const token = invite2.data.link.split('/invite/')[1];
check('a new invitation cancels the previous link', (await client().get(`/auth/invite/${first}`)).status === 404);
check('a made-up link reveals nothing', (await client().get('/auth/invite/not-a-real-token-0000000000000')).status === 404);
const seen = await client().get(`/auth/invite/${token}`);
check('the link shows who it is for', seen.status === 200 && seen.data.fullName === 'Kabir Anand' && seen.data.organizationName === 'Halcyon Dynamics');
check('a weak password is refused', (await client().post(`/auth/invite/${token}`, { password: 'short' })).status === 400);
const accepted = await client().post(`/auth/invite/${token}`, { password: 'correct horse battery 9' });
check('accepting sets a password and signs them in', accepted.status === 200 && !!accepted.setCookie, accepted.message);
check('the link works only once', (await client().post(`/auth/invite/${token}`, { password: 'another long password 1' })).status === 404);
check('HR cannot invite someone who already has a login', (await hr.post(`/employees/${kabirEmp.id}/invite`)).status === 409);
const kabir = client(accepted.setCookie);
const me = (await kabir.get('/auth/me')).data;
check('the new login is an employee account tied to their record', me.user.systemRole === 'EMPLOYEE' && me.user.employeeId === kabirEmp.id);
const portal = (await kabir.get('/portal')).data;
check('their own tasks, which had no owner, are now theirs', portal.onboarding?.tasks.length === 4 && portal.onboarding.tasks.every((t) => t.canAct));

console.log('── Submitting details ──');
const D_URL = `/employees/${kabirEmp.id}/details`;
let d = (await kabir.get(D_URL)).data;
check('the employee sees five required items, none submitted', d.items.length === 5 && d.items.every((i) => i.required && i.status === 'NOT_SUBMITTED') && d.can.edit && !d.can.verify);
const submitTask = portal.onboarding.tasks.find((t) => t.title.startsWith('Submit identity'));
let r = await kabir.post(`/tasks/${submitTask.id}/status`, { action: 'complete' });
check('the submit task cannot be ticked off with nothing submitted', r.status === 409 && r.message.includes('still to be submitted'), r.message);

r = await kabir.put(`${D_URL}/AADHAAR`, { number: wrongAadhaar });
check('a mistyped Aadhaar number is caught by its checksum', r.status === 400 && r.fields.number?.includes('not valid'), r.fields.number);
r = await kabir.put(`${D_URL}/AADHAAR`, { number: `${aadhaar.slice(0, 4)} ${aadhaar.slice(4, 8)} ${aadhaar.slice(8)}` });
check('Aadhaar is saved but not "submitted" until proof is attached', r.status === 200 && r.data.status === 'NOT_SUBMITTED');
const item = async (kind, who = kabir) => (await who.get(D_URL)).data.items.find((i) => i.kind === kind);
let a = await item('AADHAAR');
check('only a masked Aadhaar is shown back', a.masked.number === `XXXX XXXX ${aadhaar.slice(-4)}` && a.awaitingDocument);
check('an executable is not accepted as proof', (await kabir.upload(proof(a.id, 'card.exe', new Blob(['MZ'], { type: 'application/x-msdownload' })))).status === 400);
check('a spreadsheet is not accepted as proof', (await kabir.upload(proof(a.id, 'card.xlsx', new Blob(['PK'], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })))).status === 400);
const up = await kabir.upload(proof(a.id, 'aadhaar-masked.pdf'));
check('proof uploads', up.status === 201, up.message);
check('with proof attached it becomes submitted', (await item('AADHAAR')).status === 'SUBMITTED');

r = await kabir.put(`${D_URL}/PAN`, { number: 'ABC1234' });
check('a malformed PAN is refused', r.status === 400 && !!r.fields.number);
await kabir.put(`${D_URL}/PAN`, { number: 'abcpk1234f' });
await kabir.upload(proof((await item('PAN')).id, 'pan.pdf'));
r = await kabir.put(`${D_URL}/BANK_ACCOUNT`, { holderName: 'Kabir Anand', accountNumber: '12345', ifsc: 'HDFC1001234', bankName: 'HDFC Bank' });
check('bad bank details are refused field by field', r.status === 400 && !!r.fields.accountNumber && !!r.fields.ifsc);
await kabir.put(`${D_URL}/BANK_ACCOUNT`, { holderName: 'Kabir Anand', accountNumber: '50100234567891', ifsc: 'hdfc0001234', bankName: 'HDFC Bank' });
await kabir.upload(proof((await item('BANK_ACCOUNT')).id, 'cheque.pdf'));
await kabir.put(`${D_URL}/ADDRESS`, { current: '14 Orchard Lane, Indiranagar, near the metro station', city: 'Bengaluru', state: 'Karnataka', pincode: '560038' });
await kabir.upload(proof((await item('ADDRESS')).id, 'rent-agreement.pdf'));
r = await kabir.put(`${D_URL}/PHONE`, { mobile: '12345', emergencyName: 'Asha Anand', emergencyPhone: '9886012345' });
check('an invalid mobile number is refused', r.status === 400 && !!r.fields.mobile);
r = await kabir.put(`${D_URL}/PHONE`, { mobile: '+91 98450 12345', emergencyName: 'Asha Anand', emergencyRelation: 'Mother', emergencyPhone: '9886012345' });
check('phone needs no proof and is submitted straight away', r.status === 200 && r.data.status === 'SUBMITTED');
d = (await kabir.get(D_URL)).data;
check('all five are now submitted', d.summary.submitted === 5 && d.summary.verified === 0);
check('values are shown masked, never in full', d.items.find((i) => i.kind === 'PAN').masked.number === 'AB••••••4F' && d.items.find((i) => i.kind === 'BANK_ACCOUNT').masked.accountNumber === '•••• 7891' && !JSON.stringify(d).includes('50100234567891') && !JSON.stringify(d).includes('ABCPK1234F'));
check('the submit task can now be completed', (await kabir.post(`/tasks/${submitTask.id}/status`, { action: 'complete' })).status === 200);
check('HR is told everything is ready to verify', (await hr.get('/notifications?unread=true')).data.items.some((n) => n.type === 'DOCUMENT_REVIEW_REQUIRED' && n.title.includes('Kabir Anand')));

console.log('── Privacy ──');
const mgrView = (await manager.get(D_URL)).data;
check('the manager sees only whether each item is done', mgrView.items.length === 5 && mgrView.items.every((i) => i.masked === null && i.documents.length === 0) && !mgrView.can.see && mgrView.summary.submitted === 5);
check('the manager cannot download the proof', (await manager.get(`/documents/${up.data.id}/download`)).status === 404);
check('the manager cannot reveal values', (await manager.post(`/details/${a.id}/reveal`)).status === 403);
check('the manager cannot verify', (await manager.post(`/details/${a.id}/verify`)).status === 403);
check('IT, who has tasks on this onboarding, sees no values either', (await it.get(D_URL)).data.items.every((i) => i.masked === null) && (await it.get(`/documents/${up.data.id}/download`)).status === 404);
check('the employee cannot open a colleague\'s details', (await kabir.get(`/employees/${diyaEmp.id}/details`)).status === 404);
check('the employee can download their own proof', (await kabir.get(`/documents/${up.data.id}/download`)).status === 200);
check('proof for personal details is not listed with ordinary documents', (await hr.get(`/employees/${kabirEmp.id}`)).data.documents.length === 0);

console.log('── Verification ──');
const hrTask = (await hr.get(`/transitions/${kabirCase.id}`)).data.tasks.find((t) => t.title.startsWith('Verify submitted'));
r = await hr.post(`/tasks/${hrTask.id}/status`, { action: 'complete' });
check('HR cannot tick off verification while items are unverified', r.status === 409 && r.message.includes('not been verified'), r.message);
check('the employee cannot verify their own details', (await kabir.post(`/details/${a.id}/verify`)).status === 403);
const pan = await item('PAN', hr);
const revealed = await hr.post(`/details/${pan.id}/reveal`);
check('HR can reveal the full PAN', revealed.status === 200 && revealed.data.values.number === 'ABCPK1234F');
const aadhaarRevealed = await hr.post(`/details/${a.id}/reveal`);
check('the full Aadhaar number was never stored: only the last four digits exist', JSON.stringify(aadhaarRevealed.data.values) === JSON.stringify({ last4: aadhaar.slice(-4) }));
check('HR can download the proof', (await hr.get(`/documents/${up.data.id}/download`)).status === 200);
const feed = (await hr.get(`/employees/${kabirEmp.id}`)).data.activity.map((x) => x.summary).join(' | ');
check('activity records that details were entered, without any values', feed.includes('entered their pan details') && !feed.includes('ABCPK') && !feed.includes('7891'));
const bank = await item('BANK_ACCOUNT', hr);
check('sending back needs a reason', (await hr.post(`/details/${bank.id}/reject`, { reason: '' })).status === 400);
check('HR sends the bank details back', (await hr.post(`/details/${bank.id}/reject`, { reason: 'The cheque shows a different account number.' })).status === 200);
check('the employee is told what to correct', (await kabir.get('/notifications?unread=true')).data.items.some((n) => n.title.includes('bank account') && n.body.includes('different account number')));
check('…and sees the reason on the item', (await item('BANK_ACCOUNT')).rejectionReason?.includes('different account number'));
r = await kabir.put(`${D_URL}/BANK_ACCOUNT`, { holderName: 'Kabir Anand', accountNumber: '50100234567892', ifsc: 'HDFC0001234', bankName: 'HDFC Bank' });
check('correcting it resubmits it', r.data.status === 'SUBMITTED' && (await item('BANK_ACCOUNT')).rejectionReason === null);
for (const i of (await hr.get(D_URL)).data.items) await hr.post(`/details/${i.id}/verify`);
d = (await hr.get(D_URL)).data;
check('HR verifies all five', d.summary.verified === 5 && d.items.every((i) => i.verifiedBy === 'Ananya Krishnan'));
check('verification can now be ticked off', (await hr.post(`/tasks/${hrTask.id}/status`, { action: 'complete' })).status === 200);
check('proof of verified details cannot be removed', (await kabir.post(`/documents/${up.data.id}`)).status !== 204 && (await fetch(`${BASE}/documents/${up.data.id}`, { method: 'DELETE', headers: { cookie: accepted.setCookie } })).status === 409);
r = await kabir.put(`${D_URL}/PHONE`, { mobile: '9845099999', emergencyName: 'Asha Anand', emergencyPhone: '9886012345' });
check('changing a verified detail sends it back for verification', r.data.status === 'SUBMITTED' && (await item('PHONE', hr)).verifiedBy === null);

console.log('── A cancelled onboarding does not keep the data ──');
const aaravEmp = (await hr.get('/employees?q=Aarav%20Shetty')).data.items[0];
const aaravCase = (await hr.get('/transitions?type=ONBOARDING&q=Aarav')).data.items[0];
const before = (await hr.get(`/employees/${aaravEmp.id}/details`)).data.summary.submitted;
await hr.post(`/transitions/${aaravCase.id}/cancel`, { reason: 'Candidate declined the offer.' });
const after = (await hr.get(`/employees/${aaravEmp.id}/details`)).data;
check('details of someone who never joined are deleted when their onboarding is cancelled', before === 1 && after.summary.submitted === 0 && after.items.every((i) => i.id === null));

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
