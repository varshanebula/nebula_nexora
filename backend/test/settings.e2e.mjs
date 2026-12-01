/**
 * End-to-end check of account security (password, sessions, two-step sign-in,
 * password reset), organisation settings, users and roles, policies and
 * consent, and data retention.
 * Needs the API running with freshly seeded demo data, and docker for the
 * database steps. Takes about two minutes: sign-in is rate-limited, so it
 * pauses twice. Re-seed afterwards.
 */
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';

const BASE = process.env.API_URL ?? 'http://127.0.0.1:4000/api';
const PASSWORD = process.env.SEED_PASSWORD ?? 'Nexora@2026';
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};
const sql = (q) => execFileSync('docker', ['exec', 'nexora-postgres-1', 'psql', '-U', 'nexora', '-d', 'nexora', '-At', '-c', q], { encoding: 'utf8' }).trim();
const pause = async (why) => { console.log(`…waiting a minute (${why})`); await new Promise((r) => setTimeout(r, 61_000)); };

// An independent implementation of RFC 6238, so the server is not checked against its own code.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function totp(secret, offsetSteps = 0) {
  let bits = '';
  for (const c of secret) bits += B32.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offsetSteps));
  const mac = createHmac('sha1', key).update(counter).digest();
  const o = mac[19] & 15;
  return String((((mac[o] & 127) << 24) | (mac[o + 1] << 16) | (mac[o + 2] << 8) | mac[o + 3]) % 1e6).padStart(6, '0');
}

function client(cookie = '') {
  const call = async (method, p, body) => {
    const r = await fetch(BASE + p, { method, headers: { ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = null; }
    return { status: r.status, data, text, setCookie: r.headers.getSetCookie()[0]?.split(';')[0], message: data?.error?.message ?? '', code: data?.error?.code, fields: data?.error?.details?.fields ?? {} };
  };
  return { cookie, get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), put: (p, b) => call('PUT', p, b), patch: (p, b) => call('PATCH', p, b), del: (p) => call('DELETE', p) };
}
const anon = client();
const rawLogin = (name, password = PASSWORD) => anon.post('/auth/login', { email: `${name}@halcyon.example`, password });
async function login(name, password = PASSWORD) {
  const r = await rawLogin(name, password);
  if (!r.setCookie) throw new Error(`login failed for ${name}: ${r.status} ${r.message}`);
  return client(r.setCookie);
}

const admin = await login('meera.nair');
const hr = await login('ananya.krishnan');
const vikram = await login('vikram.desai');
let dev = await login('dev.malhotra');
const devOther = await login('dev.malhotra'); // the same person on a second device
const diya = await login('diya.banerjee');
const users = (await admin.get('/settings/users')).data;
const userId = (name) => users.find((u) => u.name === name).id;

console.log('══ Password and sessions ══');
let acct = (await dev.get('/account')).data;
check('the account page shows where the person is signed in', acct.email === 'dev.malhotra@halcyon.example' && acct.sessions.length === 2 && acct.sessions.filter((s) => s.current).length === 1 && !acct.twoFactor.enabled);
check('the current password is needed to change it', !!(await dev.post('/account/password', { password: 'wrong', newPassword: 'Correct-Horse-9' })).fields.password);
check('a weak or reused password is refused', !!(await dev.post('/account/password', { password: PASSWORD, newPassword: 'short' })).fields.newPassword && !!(await dev.post('/account/password', { password: PASSWORD, newPassword: 'aaaaaaaaaaaa' })).fields.newPassword && !!(await dev.post('/account/password', { password: PASSWORD, newPassword: PASSWORD })).fields.newPassword);
const NEW = 'Correct-Horse-9';
check('the password is changed', (await dev.post('/account/password', { password: PASSWORD, newPassword: NEW })).status === 200);
check('other devices are signed out; this one stays in', (await devOther.get('/account')).status === 401 && (await dev.get('/account')).status === 200);
check('the old password no longer works and the new one does', (await rawLogin('dev.malhotra')).status === 401 && !!(await rawLogin('dev.malhotra', NEW)).setCookie);
check('the owner is told about the change', (await dev.get('/notifications?unread=true')).data.items.some((n) => n.type === 'SECURITY_ALERT' && n.title === 'Your password was changed'));
acct = (await dev.get('/account')).data;
const other = acct.sessions.find((s) => !s.current);
check('one session can be ended; the current one only by signing out', (await dev.del(`/account/sessions/${other.id}`)).status === 204 && (await dev.del(`/account/sessions/${acct.sessions.find((s) => s.current).id}`)).status === 409);
const vikramSession = (await vikram.get('/account')).data.sessions[0].id;
check('nobody can end someone else\'s session', (await dev.del(`/account/sessions/${vikramSession}`)).status === 404 && (await vikram.get('/account')).status === 200);

console.log('══ Two-step sign-in ══');
check('setting it up needs the password', !!(await dev.post('/account/2fa/setup', { password: 'wrong' })).fields.password);
let r = await dev.post('/account/2fa/setup', { password: NEW });
const secret = r.data.secret;
check('setup returns a secret for the authenticator app', /^[A-Z2-7]{32}$/.test(secret) && r.data.otpauthUrl.startsWith('otpauth://totp/NEXORA%3Adev.malhotra%40halcyon.example?secret=' + secret));
check('nothing changes until a code proves the app has it', !(await dev.get('/account')).data.twoFactor.enabled && !!(await dev.post('/account/2fa/enable', { code: '000000' })).fields.code);
const firstCode = totp(secret);
r = await dev.post('/account/2fa/enable', { code: firstCode });
const recovery = r.data.recoveryCodes;
check('a correct code turns it on and gives ten recovery codes, once', r.status === 200 && recovery.length === 10 && /^[0-9a-f]{5}-[0-9a-f]{5}$/.test(recovery[0]) && (await dev.get('/auth/me')).data.user.twoFactorEnabled);
check('the secret and recovery codes are not stored readably', sql(`select count(*) from "User" where email = 'dev.malhotra@halcyon.example' and "twoFactorSecret" like 'v1.%' and not ("recoveryCodes" && array['${recovery[0]}'])`) === '1');

// Straight away, while that first code is still inside its time window: it must not work a second time.
r = await rawLogin('dev.malhotra', NEW);
const challenge = r.data.challenge;
check('the password alone no longer signs in', r.status === 200 && r.data.twoFactorRequired && !r.setCookie && !!challenge);
check('a wrong code is refused', (await anon.post('/auth/login/verify', { challenge, code: '000000' })).status === 401);
check('the code used to turn it on cannot be used again', (await anon.post('/auth/login/verify', { challenge, code: firstCode })).status === 401);
await pause('sign-in is limited to ten attempts a minute, and a fresh code is needed');
r = await anon.post('/auth/login/verify', { challenge, code: totp(secret) });
check('the sign-in ticket lasts five minutes: a fresh code a minute later still works', r.status === 200 && !!r.setCookie, r.message);
const usedCode = totp(secret);
dev = client(r.setCookie);
check('the sign-in ticket works only once', (await anon.post('/auth/login/verify', { challenge, code: usedCode })).status === 401);
r = await rawLogin('dev.malhotra', NEW);
let v = await anon.post('/auth/login/verify', { challenge: r.data.challenge, code: recovery[0] });
check('a recovery code signs in when the phone is not to hand', v.status === 200 && v.data.usedRecoveryCode && v.data.recoveryCodesLeft === 9);
r = await rawLogin('dev.malhotra', NEW);
check('…and works only once', (await anon.post('/auth/login/verify', { challenge: r.data.challenge, code: recovery[0] })).status === 401);
for (let i = 0; i < 4; i++) await anon.post('/auth/login/verify', { challenge: r.data.challenge, code: '111111' });
check('after five wrong codes the sign-in must start again, even with a right one', (await anon.post('/auth/login/verify', { challenge: r.data.challenge, code: recovery[1] })).status === 401);
check('turning it off needs the password and a code', !!(await dev.post('/account/2fa/disable', { password: 'wrong', code: recovery[2] })).fields.password && !!(await dev.post('/account/2fa/disable', { password: NEW, code: '000000' })).fields.code);
r = await dev.post('/account/2fa/recovery-codes', { password: NEW, code: recovery[2] });
check('recovery codes can be replaced, which cancels the old ones', r.data.recoveryCodes.length === 10 && !!(await dev.post('/account/2fa/disable', { password: NEW, code: recovery[3] })).fields.code);
const recovery2 = r.data.recoveryCodes;

console.log('══ Password reset ══');
const known = await anon.post('/auth/forgot', { email: 'dev.malhotra@halcyon.example' });
const unknown = await anon.post('/auth/forgot', { email: 'nobody.here@halcyon.example' });
check('asking for a reset reveals nothing about whether the address exists', known.status === 200 && known.text === unknown.text);
check('…but a single-use link was created for the real account only', sql(`select count(*) from "PasswordReset" r join "User" u on u.id = r."userId" where u.email = 'dev.malhotra@halcyon.example' and r."usedAt" is null`) === '1' && sql(`select count(*) from "PasswordReset"`) === '1');
check('only an administrator can create a reset link, and not for themselves', (await hr.post(`/settings/users/${userId('Dev Malhotra')}/reset-link`)).status === 403 && (await admin.post(`/settings/users/${userId('Meera Nair')}/reset-link`)).status === 403);
r = await admin.post(`/settings/users/${userId('Dev Malhotra')}/reset-link`);
const token = r.data.link.split('/reset/')[1];
check('an administrator creates a link to pass on', r.status === 200 && r.data.link.includes('/reset/') && token.length > 30 && sql(`select count(*) from "PasswordReset" where "tokenHash" = '${token}'`) === '0');
check('the link says who it is for; a made-up one says nothing', (await anon.get(`/auth/reset/${token}`)).data.name === 'Dev Malhotra' && (await anon.get('/auth/reset/not-a-real-token-000000000000000')).status === 404);
check('a weak password is refused', (await anon.post(`/auth/reset/${token}`, { password: 'short' })).status === 400);
const RESET = 'Tabla-Monsoon-42';
check('a new password is set from the link', (await anon.post(`/auth/reset/${token}`, { password: RESET })).status === 200);
check('the link works only once, and every session is ended', (await anon.post(`/auth/reset/${token}`, { password: 'Another-One-77x' })).status === 404 && (await dev.get('/account')).status === 401);

await pause('sign-in is limited to ten attempts a minute');
r = await rawLogin('dev.malhotra', RESET);
check('a reset link does not get past two-step sign-in', r.data.twoFactorRequired === true && !r.setCookie);
v = await anon.post('/auth/login/verify', { challenge: r.data.challenge, code: recovery2[0] });
dev = client(v.setCookie);
check('the owner is told a link was created', (await dev.get('/notifications?unread=true')).data.items.some((n) => n.title === 'A password reset link was created for you'));
check('an administrator can reset two-step sign-in for someone who lost their phone', (await hr.post(`/settings/users/${userId('Dev Malhotra')}/reset-2fa`)).status === 403 && (await admin.post(`/settings/users/${userId('Dev Malhotra')}/reset-2fa`)).status === 200 && (await dev.get('/account')).status === 401);
r = await rawLogin('dev.malhotra', RESET);
dev = client(r.setCookie);
check('they then sign in with the password alone and can set it up again', !!r.setCookie && !(await dev.get('/account')).data.twoFactor.enabled);

console.log('══ Requiring two-step sign-in ══');
check('an administrator cannot require it for their own role before having it', !!(await admin.put('/settings/security', { requireTwoFactorFor: ['ADMIN'], requireConsentForDetails: false })).fields.requireTwoFactorFor);
check('only an administrator changes the security policy', (await hr.put('/settings/security', { requireTwoFactorFor: [], requireConsentForDetails: false })).status === 403);
check('it is required for managers', (await admin.put('/settings/security', { requireTwoFactorFor: ['MANAGER'], requireConsentForDetails: false })).data.requireTwoFactorFor.join() === 'MANAGER');
r = await vikram.get('/leave/me');
check('a manager without it is stopped everywhere except their account', r.status === 403 && r.code === 'TWO_FACTOR_REQUIRED' && (await vikram.get('/dashboard')).status === 403 && (await vikram.get('/account')).status === 200 && (await vikram.get('/auth/me')).data.user.mustSetUpTwoFactor === true);
check('other roles are not affected', (await hr.get('/leave/me')).status === 200);
const vs = (await vikram.post('/account/2fa/setup', { password: PASSWORD })).data.secret;
r = await vikram.post('/account/2fa/enable', { code: totp(vs) });
check('once set up, everything works again', r.status === 200 && (await vikram.get('/leave/me')).status === 200);
check('it cannot be turned off while the organisation requires it', (await vikram.post('/account/2fa/disable', { password: PASSWORD, code: r.data.recoveryCodes[0] })).status === 403);
await admin.put('/settings/security', { requireTwoFactorFor: [], requireConsentForDetails: false });
check('with the requirement lifted it can be', (await vikram.post('/account/2fa/disable', { password: PASSWORD, code: r.data.recoveryCodes[0] })).status === 200);

console.log('══ Users and roles ══');
check('only administrators manage users', (await hr.get('/settings/users')).status === 403 && (await vikram.patch(`/settings/users/${userId('Dev Malhotra')}`, { systemRole: 'ADMIN' })).status === 403);
check('nobody changes their own role or deactivates themselves', (await admin.patch(`/settings/users/${userId('Meera Nair')}`, { systemRole: 'EMPLOYEE' })).status === 403 && (await admin.patch(`/settings/users/${userId('Meera Nair')}`, { isActive: false })).status === 403);
r = await admin.patch(`/settings/users/${userId('Dev Malhotra')}`, { systemRole: 'MANAGER' });
check('a role change takes effect at once: the person is signed out', r.status === 200 && (await dev.get('/account')).status === 401);
dev = await login('dev.malhotra', RESET);
check('…and signs back in with the new role\'s permissions', (await dev.get('/auth/me')).data.user.permissions.includes('transitions:create'));
await admin.patch(`/settings/users/${userId('Dev Malhotra')}`, { systemRole: 'EMPLOYEE' });
r = await admin.patch(`/settings/users/${userId('Dev Malhotra')}`, { isActive: false });
check('a deactivated login cannot sign in, and cannot be sent a reset link', r.status === 200 && (await rawLogin('dev.malhotra', RESET)).status === 401 && (await admin.post(`/settings/users/${userId('Dev Malhotra')}/reset-link`)).status === 409);
await admin.patch(`/settings/users/${userId('Dev Malhotra')}`, { isActive: true });
dev = await login('dev.malhotra', RESET);

console.log('══ Organisation ══');
check('only administrators open organisation settings', (await hr.get('/settings/organisation')).status === 403);
let org = (await admin.get('/settings/organisation')).data;
check('they show the name, email, security policy and portal content', org.name === 'Halcyon Dynamics' && org.emailNotifications === false && org.portal.policies.length === 4 && org.portal.faqs.length === 4);
r = await admin.put('/settings/organisation', { name: 'Halcyon Dynamics Pvt Ltd' });
check('the organisation can be renamed', r.status === 200 && (await dev.get('/auth/me')).data.organization.name === 'Halcyon Dynamics Pvt Ltd');
await admin.put('/settings/organisation', { name: 'Halcyon Dynamics' });
check('email copies of notifications can be switched on', (await admin.put('/settings/notifications', { enabled: true })).data.enabled === true);
await admin.put('/settings/notifications', { enabled: false });
r = await admin.put('/settings/portal', { ...org.portal, intro: 'Welcome to Halcyon.', faqs: [...org.portal.faqs, { question: 'Is there parking?', answer: 'Yes, in the basement. Ask reception for a pass.' }] });
check('the joiner portal content can be edited, and joiners see it', r.status === 200 && (await diya.get('/portal')).text.includes('Is there parking?'));
check('portal content is validated', (await admin.put('/settings/portal', { ...org.portal, faqs: [{ question: '', answer: 'x' }] })).status === 400);
await admin.put('/settings/portal', org.portal);

console.log('══ Policies and consent ══');
let pol = (await dev.get('/policies')).data;
const infosec = pol.items.find((p) => p.title === 'Information security policy');
check('each person sees what they have and have not accepted', pol.items.length === 3 && !pol.canManage && infosec.acknowledgedAt === null && pol.items.find((p) => p.title === 'Code of conduct').acknowledgedAt !== null && (await dev.get('/auth/me')).data.policiesToRead === 1);
check('accepting must name the version that was read', (await dev.post(`/policies/${infosec.id}/acknowledge`, { version: 7 })).status === 409);
check('a policy is accepted', (await dev.post(`/policies/${infosec.id}/acknowledge`, { version: 1 })).status === 200 && (await dev.get('/auth/me')).data.policiesToRead === 0);
check('only people operations publish policies', (await dev.post('/policies', { title: 'My rules', body: 'Everyone must agree with Dev at all times.' })).status === 403 && (await vikram.get('/policies/admin')).status === 403);
r = await hr.post('/policies', { title: 'Travel policy', body: 'Book economy for flights under four hours. Claims need a receipt.' });
check('a new policy is published and everyone is asked to read it', r.status === 201 && (await dev.get('/auth/me')).data.policiesToRead === 1 && (await dev.get('/notifications?unread=true')).data.items.some((n) => n.type === 'POLICY_PUBLISHED' && n.title.includes('Travel policy')));
const body = 'We treat everyone with respect, in the office and online.';
r = await hr.put(`/policies/${pol.items.find((p) => p.title === 'Code of conduct').id}`, { title: 'Code of conduct', body, newVersion: false });
check('text people have accepted cannot be changed quietly', r.status === 409 && /new version/.test(r.message));
const conductId = pol.items.find((p) => p.title === 'Code of conduct').id;
r = await hr.put(`/policies/${conductId}`, { title: 'Code of conduct', body, newVersion: true });
pol = (await dev.get('/policies')).data;
const conduct = pol.items.find((p) => p.id === conductId);
check('a new version asks everyone to accept again, and keeps the old record', r.data.version === 2 && conduct.acknowledgedAt === null && conduct.acceptedOlderVersion && sql(`select count(*) from "PolicyAcknowledgement" where "policyId" = '${conductId}' and version = 1`) !== '0');
await dev.post(`/policies/${conductId}/acknowledge`, { version: 2 });
r = await hr.get(`/policies/${conductId}/acknowledgements`);
check('people operations see who has accepted the current version', r.data.version === 2 && r.data.people.find((p) => p.name === 'Dev Malhotra').acknowledgedAt !== null && r.data.people.find((p) => p.name === 'Vikram Desai').acknowledgedAt === null);
// Consent before personal details.
const diyaEmp = (await hr.get('/employees?q=Diya')).data.items[0];
const phone = { mobile: '9845012345', emergencyName: 'R. Banerjee', emergencyRelation: 'Parent', emergencyPhone: '9886023456' };
sql(`update "EmployeeDetail" set status = 'SUBMITTED', "verifiedAt" = null where "employeeId" = '${diyaEmp.id}' and kind = 'PHONE'`);
await admin.put('/settings/security', { requireTwoFactorFor: [], requireConsentForDetails: true });
r = await diya.put(`/employees/${diyaEmp.id}/details/PHONE`, phone);
check('where consent is required, personal details cannot be submitted before accepting the privacy notice', r.status === 409 && r.message.includes('Employee privacy notice'), r.message);
check('people operations entering details on someone\'s behalf are not blocked by that person\'s consent', (await hr.put(`/employees/${diyaEmp.id}/details/PHONE`, phone)).status === 200);
const privacy = (await diya.get('/policies')).data.items.find((p) => p.kind === 'PRIVACY');
await diya.post(`/policies/${privacy.id}/acknowledge`, { version: privacy.version });
check('after accepting it, they can', (await diya.put(`/employees/${diyaEmp.id}/details/PHONE`, phone)).status === 200);
check('the acceptance is recorded with its date and version', sql(`select count(*) from "PolicyAcknowledgement" a join "User" u on u.id = a."userId" where u.email = 'diya.banerjee@halcyon.example' and a."policyId" = '${privacy.id}' and a.version = ${privacy.version} and a."acknowledgedAt" is not null`) === '1');
await admin.put('/settings/security', { requireTwoFactorFor: [], requireConsentForDetails: false });

console.log('══ Retention ══');
check('only administrators see or run retention', (await hr.get('/settings/retention')).status === 403 && (await hr.post('/settings/retention/run', { confirm: 'DELETE' })).status === 403);
let ret = (await admin.get('/settings/retention')).data;
check('the preview shows what would be removed, before anything is', ret.policy.auditTrailMonths === 84 && ret.preview.leavers.length === 0 && typeof ret.preview.notifications === 'number');
check('the audit trail is always kept for at least a year', (await admin.put('/settings/retention', { ...ret.policy, auditTrailMonths: 6 })).status === 400);
// Age some data: old read notifications, and someone who left three years ago with personal details on file.
const mira = (await hr.get('/employees?q=Mira')).data.items[0];
sql(`update "Notification" set "readAt" = now() - interval '400 days', "createdAt" = now() - interval '401 days' where id in (select id from "Notification" order by "createdAt" limit 5)`);
sql(`update "Employee" set status = 'DEPARTED', "lastWorkingDay" = current_date - interval '3 years' where id = '${mira.id}'`);
sql(`update "ActivityLog" set "createdAt" = now() - interval '8 years' where id in (select id from "ActivityLog" where action not like 'settings.%' order by "createdAt" limit 3)`);
const before = { details: sql(`select count(*) from "EmployeeDetail" where "employeeId" = '${mira.id}'`), payslips: sql('select count(*) from "Payslip"'), ledger: sql('select count(*) from "LeaveLedgerEntry"') };
ret = (await admin.get('/settings/retention')).data;
check('the preview names former employees whose details are due to go', ret.preview.notifications === 5 && ret.preview.auditEntries === 3 && ret.preview.leavers.length === 1 && ret.preview.leavers[0].name === 'Mira Thomas' && before.details === '5');
check('nothing is deleted without typing the confirmation', (await admin.post('/settings/retention/run', {})).status === 400 && (await admin.post('/settings/retention/run', { confirm: 'delete' })).status === 400 && sql(`select count(*) from "EmployeeDetail" where "employeeId" = '${mira.id}'`) === '5');
r = await admin.post('/settings/retention/run', { confirm: 'DELETE' });
check('the run removes exactly what the preview showed', r.status === 200 && r.data.notifications === 5 && r.data.leavers === 1 && r.data.auditEntries === 3 && r.data.filesFailed === 0, JSON.stringify(r.data));
check('the former employee\'s identity and bank details are gone; the employee record remains', sql(`select count(*) from "EmployeeDetail" where "employeeId" = '${mira.id}'`) === '0' && sql(`select count(*) from "Employee" where id = '${mira.id}'`) === '1');
check('pay and leave records are never touched', sql('select count(*) from "Payslip"') === before.payslips && sql('select count(*) from "LeaveLedgerEntry"') === before.ledger);
ret = (await admin.get('/settings/retention')).data;
check('the run itself is on record, and a second run finds nothing', ret.lastRun?.summary.includes('personal details of 1 former employees') && ret.preview.leavers.length === 0 && (await admin.post('/settings/retention/run', { confirm: 'DELETE' })).data.notifications === 0);

console.log('══ What is recorded ══');
const logs = sql(`select count(*) filter (where summary ~* '${NEW}|${RESET}|${secret}' or summary ~ '[0-9a-f]{5}-[0-9a-f]{5}'), count(*) from "ActivityLog" where action like 'auth.%' or action like 'settings.%' or action like 'policy.%'`).split('|');
check('security events are audited, without passwords, secrets or codes', logs[0] === '0' && Number(logs[1]) > 25, logs.join(' of '));
check('they stay out of the dashboard feed', !/changed their password|two-step|Retention run|reset link/i.test((await hr.get('/dashboard')).text));

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
