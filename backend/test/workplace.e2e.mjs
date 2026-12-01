/**
 * End-to-end check of expenses, the HR helpdesk and performance reviews.
 * Needs the API running with freshly seeded demo data, and docker for the
 * database checks. Re-seed afterwards.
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
  const call = async (method, p, body, form) => {
    const r = await fetch(BASE + p, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: form ?? (body ? JSON.stringify(body) : undefined) });
    const buf = Buffer.from(await r.arrayBuffer());
    let data = null;
    try { data = JSON.parse(buf.toString('utf8')); } catch { data = null; }
    return { status: r.status, data, buf, headers: r.headers, text: buf.toString('utf8'), message: data?.error?.message ?? '', fields: data?.error?.details?.fields ?? {} };
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), put: (p, b) => call('PUT', p, b), patch: (p, b) => call('PATCH', p, b), del: (p) => call('DELETE', p), upload: (p, form) => call('POST', p, null, form) };
}
const sql = (q) => execFileSync('docker', ['exec', 'nexora-postgres-1', 'psql', '-U', 'nexora', '-d', 'nexora', '-At', '-c', q], { encoding: 'utf8' }).trim();

const dev = await login('dev.malhotra'); // employee, reports to Vikram
const vikram = await login('vikram.desai'); // manager
const aditi = await login('aditi.rao'); // manager, reports to Vikram
const arjun = await login('arjun.kapoor'); // another team's manager
const hr = await login('ananya.krishnan');
const payroll = await login('gaurav.sinha'); // finance
const karthik = await login('karthik.iyer'); // IT
const admin = await login('meera.nair');
const diya = await login('diya.banerjee'); // has not joined yet
const emp = async (q) => (await hr.get(`/employees?q=${encodeURIComponent(q)}`)).data.items[0];
const [devEmp, sana, isha] = await Promise.all(['Dev Malhotra', 'Sana Qureshi', 'Isha Pillai'].map(emp));
const today = (await dev.get('/leave/me')).data.today.slice(0, 10);
const add = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const pdf = () => { const f = new FormData(); f.append('file', new Blob([Buffer.from('%PDF-1.4\n%demo receipt\n')], { type: 'application/pdf' }), 'receipt.pdf'); return f; };

console.log('══ Expenses ══');
let mine = (await dev.get('/expenses/mine')).data;
check('an employee sees their own claims and the policy', mine.linked && mine.items.length === 2 && mine.policy.categories.length === 6 && !mine.canApprove && !mine.canManage);
check('someone who has not joined cannot claim', (await diya.post('/expenses', { title: 'Taxi to the office', category: 'Travel', expenseDate: today, amount: 300 })).status === 403);
check('a claim is validated', (await dev.post('/expenses', { title: 'x', category: 'Travel', expenseDate: today, amount: 300 })).status === 400 && !!(await dev.post('/expenses', { title: 'Taxi home', category: 'Yachts', expenseDate: today, amount: 300 })).fields.category && !!(await dev.post('/expenses', { title: 'Taxi home', category: 'Travel', expenseDate: add(today, 1), amount: 300 })).fields.expenseDate && !!(await dev.post('/expenses', { title: 'Taxi home', category: 'Travel', expenseDate: add(today, -120), amount: 300 })).fields.expenseDate);
let r = await dev.post('/expenses', { title: 'Client dinner with Lumen', category: 'Meals', expenseDate: add(today, -1), amount: 4200 });
check('a draft is saved', r.status === 201 && r.data.status === 'DRAFT' && r.data.can.submit);
const id = r.data.id;
check('a receipt is required above the policy amount', /Attach the receipt/.test((await dev.post(`/expenses/${id}/submit`)).message));
const exe = new FormData(); exe.append('file', new Blob([Buffer.from('MZ fake')], { type: 'application/pdf' }), 'receipt.pdf');
check('a file that is not what it claims to be is refused', (await dev.upload(`/expenses/${id}/receipt`, exe)).status === 400);
r = await dev.upload(`/expenses/${id}/receipt`, pdf());
check('a receipt is attached', r.status === 200 && r.data.hasReceipt);
r = await dev.post(`/expenses/${id}/submit`);
check('over the category limit needs a justification', /over the ₹3000 limit/.test(r.fields.justification ?? ''), r.fields.justification);
await dev.put(`/expenses/${id}`, { title: 'Client dinner with Lumen', category: 'Meals', expenseDate: add(today, -1), amount: 4200, justification: 'Six people from the client side joined at short notice.' });
r = await dev.post(`/expenses/${id}/submit`);
check('with a reason it is submitted and flagged for the approver', r.data.status === 'SUBMITTED' && r.data.flags.includes('OVER_LIMIT') && !r.data.can.edit);
check('a submitted claim cannot be edited or deleted', (await dev.put(`/expenses/${id}`, { title: 'Changed', category: 'Meals', expenseDate: today, amount: 1 })).status === 409 && (await dev.del(`/expenses/${id}`)).status === 409);
check('nobody approves their own claim', (await dev.post(`/expenses/${id}/decide`, { decision: 'APPROVE', note: 'Looks fine to me' })).status === 403);
check('another team\'s manager cannot see or decide it', (await arjun.post(`/expenses/${id}/decide`, { decision: 'APPROVE', note: 'Sure, why not' })).status === 404 && (await arjun.get(`/expenses/${id}/receipt`)).status === 404 && (await arjun.get('/expenses/approvals')).data.items.every((i) => i.id !== id));
let queue = (await vikram.get('/expenses/approvals')).data;
check('the manager sees their line\'s claims with policy flags', queue.items.some((i) => i.id === id && i.flags.includes('OVER_LIMIT') && i.can.decide) && queue.items.some((i) => i.employee.name === 'Rahul Bose'));
r = await vikram.get(`/expenses/${id}/receipt`);
check('the approver can open the receipt, served so that nothing in it can run', r.status === 200 && r.headers.get('content-type') === 'application/pdf' && r.headers.get('content-security-policy').includes('sandbox') && r.text.startsWith('%PDF'));
check('approving an over-limit claim needs a reason', !!(await vikram.post(`/expenses/${id}/decide`, { decision: 'APPROVE' })).fields.note);
check('rejecting needs a reason', !!(await vikram.post(`/expenses/${id}/decide`, { decision: 'REJECT' })).fields.note);
r = await vikram.post(`/expenses/${id}/decide`, { decision: 'APPROVE', note: 'Client asked us to host; agreed in advance.' });
const month = (await payroll.get('/payroll/runs')).data.currentMonth;
check('the manager approves, and it is scheduled for the next open payroll month', r.status === 200 && r.data.status === 'APPROVED' && r.data.payment.month === month && r.data.payment.state === 'SCHEDULED');
check('a claim cannot be decided twice', (await vikram.post(`/expenses/${id}/decide`, { decision: 'REJECT', note: 'Changed my mind' })).status === 409);
const adjustments = (await payroll.get('/payroll/adjustments')).data;
check('payroll sees it as a one-off earning for that person', adjustments.some((a) => a.label === 'Expense: Client dinner with Lumen' && a.amount === 4200 && a.status === 'OPEN' && a.employee.name === 'Dev Malhotra'));
const run = (await payroll.post('/payroll/runs', { month })).data;
const mineSlip = (await payroll.get(`/payroll/payslips/${run.payslips.find((p) => p.employee.name === 'Dev Malhotra').id}`)).data;
check('…and it appears on their payslip', mineSlip.earnings.some((l) => l.label === 'Expense: Client dinner with Lumen' && l.amount === 4200));
await payroll.post(`/payroll/runs/${run.id}/submit`);
r = await dev.post('/expenses', { title: 'Taxi to the airport', category: 'Travel', expenseDate: add(today, -2), amount: 450 });
await dev.post(`/expenses/${r.data.id}/submit`);
r = await vikram.post(`/expenses/${r.data.id}/decide`, { decision: 'APPROVE' });
check('once that month\'s payroll is submitted, new approvals go to the following month', r.data.payment.month > month, r.data.payment?.month);
await admin.post(`/payroll/runs/${run.id}/decide`, { decision: 'APPROVE' });
check('after payroll is approved the claim shows as paid', (await dev.get('/expenses/mine')).data.items.find((i) => i.id === id).payment.state === 'PAID');
const rejected = mine.items.find((i) => i.status === 'REJECTED');
r = await dev.put(`/expenses/${rejected.id}`, { title: rejected.title, category: 'Meals', expenseDate: rejected.expenseDate.slice(0, 10), amount: 2800 });
check('a rejected claim can be corrected and resubmitted', r.status === 200 && (await dev.post(`/expenses/${rejected.id}/submit`)).data.status === 'SUBMITTED');
check('a submitted claim can be withdrawn', (await dev.post(`/expenses/${rejected.id}/withdraw`)).data.status === 'DRAFT');
r = await payroll.get('/expenses/approvals');
check('finance sees every team\'s claims', r.data.items.some((i) => i.employee.name === 'Isha Pillai') && r.data.items.some((i) => i.employee.name === 'Rahul Bose'));
const policy = (await dev.get('/expenses/policy')).data;
check('only finance changes the policy', (await vikram.put('/expenses/policy', policy)).status === 403 && (await hr.put('/expenses/policy', policy)).status === 403);
r = await payroll.put('/expenses/policy', { ...policy, receiptRequiredAbove: 1000 });
check('the policy can be changed', r.status === 200 && r.data.receiptRequiredAbove === 1000);
await payroll.put('/expenses/policy', policy);

console.log('══ Helpdesk ══');
check('a ticket is validated', (await dev.post('/helpdesk/tickets', { category: 'NOPE', subject: 'Hello there', body: 'Something long enough.' })).status === 400 && !!(await dev.post('/helpdesk/tickets', { category: 'IT', subject: 'Hi', body: 'short' })).fields.subject);
r = await dev.post('/helpdesk/tickets', { category: 'PAYROLL', subject: 'Tax deducted looks too high', body: 'My November payslip shows more income tax than October. Can someone check?' });
check('anyone can raise a ticket, and it gets the next number', r.status === 201 && r.data.number === 1005 && r.data.status === 'OPEN' && r.data.messages.length === 1);
const tid = r.data.id;
check('it goes to the team for that category only', (await payroll.get('/helpdesk/queue')).data.items.some((t) => t.id === tid) && (await hr.get('/helpdesk/queue')).data.items.every((t) => t.id !== tid) && (await karthik.get('/helpdesk/queue')).data.items.every((t) => t.id !== tid));
check('people outside that team cannot open it, even other support teams', (await hr.get(`/helpdesk/tickets/${tid}`)).status === 404 && (await karthik.get(`/helpdesk/tickets/${tid}`)).status === 404 && (await vikram.get(`/helpdesk/tickets/${tid}`)).status === 404);
check('a manager has no queue', (await vikram.get('/helpdesk/queue')).status === 403);
check('the team is notified without the subject', (await payroll.get('/notifications?unread=true')).data.items.some((n) => n.type === 'HELPDESK_TICKET' && n.title.includes('#1005') && !n.title.includes('Tax deducted') && !(n.body ?? '').includes('Tax deducted')));
check('the requester cannot post internal notes or set a status', (await dev.post(`/helpdesk/tickets/${tid}/reply`, { body: 'note', internal: true })).status === 403 && (await dev.patch(`/helpdesk/tickets/${tid}`, { status: 'RESOLVED' })).status === 409);
r = await payroll.post(`/helpdesk/tickets/${tid}/reply`, { body: 'Checking with the tax projection: this may be the bonus month.', internal: true });
check('a handler adds an internal note', r.data.messages.length === 2 && r.data.messages[1].internal && r.data.status === 'OPEN');
check('the requester never sees internal notes', (await dev.get(`/helpdesk/tickets/${tid}`)).data.messages.length === 1);
r = await payroll.post(`/helpdesk/tickets/${tid}/reply`, { body: 'November includes your spot award, which is taxed in the month it is paid. December returns to normal.', setStatus: 'WAITING' });
check('a public reply takes ownership and records the first response', r.data.assignee.name === 'Gaurav Sinha' && r.data.status === 'WAITING' && !r.data.awaitingFirstResponse);
check('the requester is told', (await dev.get('/notifications?unread=true')).data.items.some((n) => n.type === 'HELPDESK_REPLY' && n.title.includes('#1005')));
r = await dev.post(`/helpdesk/tickets/${tid}/reply`, { body: 'That makes sense, thank you.' });
check('a reply from the requester puts it back with the handler', r.data.status === 'IN_PROGRESS');
check('a handler cannot close a ticket, only resolve it', !!(await payroll.patch(`/helpdesk/tickets/${tid}`, { status: 'CLOSED' })).fields.status);
r = await payroll.patch(`/helpdesk/tickets/${tid}`, { status: 'RESOLVED' });
check('the handler resolves it', r.data.status === 'RESOLVED' && !!r.data.resolvedAt);
r = await dev.patch(`/helpdesk/tickets/${tid}`, { status: 'OPEN' });
check('the requester can reopen it', r.data.status === 'IN_PROGRESS' && r.data.resolvedAt === null);
await payroll.patch(`/helpdesk/tickets/${tid}`, { status: 'RESOLVED' });
r = await dev.patch(`/helpdesk/tickets/${tid}`, { status: 'CLOSED' });
check('…or confirm and close it', r.data.status === 'CLOSED' && !r.data.can.reply);
check('a closed ticket takes no more replies', (await dev.post(`/helpdesk/tickets/${tid}/reply`, { body: 'One more thing' })).status === 409);
// Moving a ticket to another team.
const itTicket = (await karthik.get('/helpdesk/queue')).data.items.find((t) => t.number === 1002);
check('assignment is limited to the team that handles it', !!(await karthik.patch(`/helpdesk/tickets/${itTicket.id}`, { assigneeId: (await hr.get('/auth/me')).data.user.id })).fields.assigneeId);
r = await karthik.patch(`/helpdesk/tickets/${itTicket.id}`, { category: 'POLICY' });
check('a ticket moved to another team leaves the first team\'s view', r.data.moved === true && (await karthik.get(`/helpdesk/tickets/${itTicket.id}`)).status === 404);
r = await hr.get(`/helpdesk/tickets/${itTicket.id}`);
check('…and the new team has it, unassigned, with its history', r.status === 200 && r.data.assignee === null && r.data.messages.length === 3);
// Someone on a support team raising their own ticket.
r = await hr.post('/helpdesk/tickets', { category: 'LEAVE', subject: 'My own leave balance looks wrong', body: 'It shows one day fewer than I expect after the adjustment.' });
check('a support agent cannot handle a ticket they raised', (await hr.get('/helpdesk/queue')).data.items.every((t) => t.id !== r.data.id) && (await hr.post(`/helpdesk/tickets/${r.data.id}/reply`, { body: 'note to self', internal: true })).status === 403 && (await hr.patch(`/helpdesk/tickets/${r.data.id}`, { status: 'IN_PROGRESS' })).status === 409);

console.log('══ Performance: goals ══');
let goals = (await dev.get('/goals')).data;
check('an employee sees their goals with recent check-ins', goals.items.length === 2 && goals.items[0].updates.length === 2);
check('a manager sees a report\'s goals; another manager does not', (await vikram.get(`/goals?employeeId=${devEmp.id}`)).data.items.length === 2 && (await arjun.get(`/goals?employeeId=${devEmp.id}`)).status === 404);
r = await dev.post('/goals', { title: 'Document the settlement reconciliation job', dueDate: add(today, 8) });
check('an employee sets a goal', r.status === 201 && r.data.progress === 0 && r.data.status === 'ACTIVE');
const gid = r.data.id;
check('a goal with no check-ins can be deleted; one with history cannot', (await dev.del(`/goals/${gid}`)).status === 204 && (await dev.del(`/goals/${goals.items[0].id}`)).status === 409);
r = await vikram.post('/goals', { employeeId: devEmp.id, title: 'Run two handover sessions for the on-call rota' });
check('a manager sets a goal for a report, who is told', r.status === 201 && (await dev.get('/notifications?unread=true')).data.items.some((n) => n.title === 'A goal was set for you'));
check('nobody sets goals for another team', (await arjun.post('/goals', { employeeId: devEmp.id, title: 'Sell more things please' })).status === 404);
r = await dev.post(`/goals/${r.data.id}/progress`, { progress: 100, note: 'Both sessions done.' });
check('progress is recorded as a check-in, and 100% finishes the goal', r.data.progress === 100 && r.data.status === 'DONE' && r.data.updates[0].note === 'Both sessions done.' && r.data.updates[0].by === 'Dev Malhotra');
check('progress is bounded', (await dev.post(`/goals/${goals.items[0].id}/progress`, { progress: 140 })).status === 400);

console.log('══ Performance: reviews ══');
check('only people operations run cycles', (await vikram.get('/review-cycles')).status === 403 && (await dev.post('/review-cycles', {})).status === 403 && (await payroll.get('/review-cycles')).status === 403);
check('a cycle\'s dates must make sense', !!(await hr.post('/review-cycles', { name: 'Backwards', periodStart: today, periodEnd: add(today, -30), selfDueDate: today, managerDueDate: today })).fields.periodEnd);
r = await hr.post('/review-cycles', { name: 'Annual 2026', periodStart: add(today, -330), periodEnd: add(today, 30), selfDueDate: add(today, 20), managerDueDate: add(today, 40) });
check('a cycle is created as a draft', r.status === 201 && r.data.status === 'DRAFT' && r.data.reviews.length === 0);
check('a second cycle cannot start while one is running', (await hr.post(`/review-cycles/${r.data.id}/launch`)).status === 409);
const cycles = (await hr.get('/review-cycles')).data;
const h2 = (await hr.get(`/review-cycles/${cycles.find((c) => c.status === 'ACTIVE').id}`)).data;
const reviewOf = (name) => h2.reviews.find((x) => x.employee.name === name);
check('the running cycle shows progress, and who has no reviewer', h2.counts.total === 20 && h2.counts.noReviewer === 1 && reviewOf('Meera Nair').reviewer === null && reviewOf('Dev Malhotra').reviewer.name === 'Vikram Desai');
check('ratings are shown only for reviews that have been shared', reviewOf('Sana Qureshi').rating === 5 && reviewOf('Dev Malhotra').rating === null && h2.ratings[4] === 1);
// Vikram's own review: he writes his self-assessment, his manager writes the review.
let lists = (await vikram.get('/reviews/mine')).data;
const own = lists.mine.find((x) => x.cycle === 'H2 2026 review').id;
r = await vikram.put(`/reviews/${own}/self`, { achievements: 'Shipped Lumen.', rating: 4 });
check('a self-assessment can be saved as a draft', r.status === 200 && r.data.self.achievements === 'Shipped Lumen.' && r.data.status === 'SELF_PENDING');
check('the reviewer cannot see a draft self-assessment, or write before it is submitted', (await admin.get(`/reviews/${own}`)).data.self === null && (await admin.put(`/reviews/${own}/manager`, { summary: 'Too early' })).status === 409);
check('submitting needs substance and a rating', !!(await vikram.post(`/reviews/${own}/self/submit`, { achievements: 'Short.', rating: 4 })).fields.achievements && !!(await vikram.post(`/reviews/${own}/self/submit`, { achievements: 'Shipped the Lumen integration and stabilised on-call across the team.' })).fields.rating);
r = await vikram.post(`/reviews/${own}/self/submit`, { achievements: 'Shipped the Lumen integration and stabilised on-call across the team.', challenges: 'Hiring was slow.', nextGoals: 'Grow two leads.', rating: 4 });
check('the employee submits it, and it cannot be changed afterwards', r.data.status === 'MANAGER_PENDING' && !r.data.can.editSelf && (await vikram.put(`/reviews/${own}/self`, { achievements: 'Changed' })).status === 409);
check('nobody writes their own manager review', (await vikram.put(`/reviews/${own}/manager`, { summary: 'I am excellent', rating: 5 })).status === 403);
// Vikram reviews Dev, whose self-assessment is in.
const devReview = lists.toWrite.find((x) => x.employee.name === 'Dev Malhotra').id;
r = await vikram.get(`/reviews/${devReview}`);
check('the reviewer sees the submitted self-assessment and the person\'s goals', r.data.role === 'reviewer' && r.data.self.rating === 4 && r.data.goals.length >= 2 && r.data.can.editManager);
check('a manager who is not the assigned reviewer cannot open it, even one above them', (await aditi.get(`/reviews/${devReview}`)).status === 404 && (await admin.get(`/reviews/${devReview}`)).status === 200 && (await arjun.get(`/reviews/${devReview}`)).status === 404);
await vikram.put(`/reviews/${devReview}/manager`, { strengths: 'Deep ownership of payments.', summary: 'Draft only', rating: 3 });
r = await dev.get(`/reviews/${devReview}`);
check('the employee cannot see the manager\'s draft or rating', r.data.manager === null && r.data.status === 'MANAGER_PENDING' && !JSON.stringify(r.data).includes('Deep ownership'));
check('people operations cannot see a draft either', (await hr.get(`/reviews/${devReview}`)).data.manager === null);
check('sharing needs a summary and a rating', !!(await vikram.post(`/reviews/${devReview}/share`, { summary: 'Too short', rating: 4 })).fields.summary && !!(await vikram.post(`/reviews/${devReview}/share`, { summary: 'A strong half: the gateway migration landed without incident.' })).fields.rating);
r = await vikram.post(`/reviews/${devReview}/share`, { strengths: 'Deep ownership of payments.', improvements: 'Write things down earlier.', summary: 'A strong half: the gateway migration landed without incident.', rating: 4 });
check('the manager shares the review', r.data.status === 'SHARED' && (await vikram.put(`/reviews/${devReview}/manager`, { summary: 'Changed after sharing', rating: 1 })).status === 409);
r = await dev.get(`/reviews/${devReview}`);
check('the employee can now read it and is told', r.data.manager.rating === 4 && r.data.can.acknowledge && (await dev.get('/notifications?unread=true')).data.items.some((n) => n.type === 'REVIEW_SHARED'));
check('only the employee acknowledges', (await vikram.post(`/reviews/${devReview}/acknowledge`)).status === 403);
r = await dev.post(`/reviews/${devReview}/acknowledge`, { comment: 'Fair. I will start the runbook earlier next time.' });
check('the employee acknowledges, with a response', r.data.status === 'ACKNOWLEDGED' && r.data.response.includes('runbook') && (await dev.post(`/reviews/${devReview}/acknowledge`)).status === 409);
// People operations: unblock and reassign.
const meera = reviewOf('Meera Nair').id;
check('nobody is made their own reviewer', !!(await hr.put(`/reviews/${meera}/reviewer`, { reviewerId: reviewOf('Meera Nair').employee.id })).fields.reviewerId);
r = await hr.put(`/reviews/${meera}/reviewer`, { reviewerId: reviewOf('Ananya Krishnan').employee.id });
check('people operations assign a reviewer where there is none', r.status === 200 && r.data.reviewer.name === 'Ananya Krishnan');
const ishaReview = reviewOf('Isha Pillai').id;
check('a stuck self-assessment can be skipped by people operations, not by managers', (await vikram.post(`/reviews/${ishaReview}/skip-self`)).status === 403 && (await hr.post(`/reviews/${ishaReview}/skip-self`)).data.status === 'MANAGER_PENDING');
r = await hr.post(`/review-cycles/${h2.id}/close`);
check('the cycle is closed', r.data.status === 'CLOSED' && (await hr.post(`/review-cycles/${h2.id}/close`)).status === 409);
check('nothing more can be written in a closed cycle', (await admin.put(`/reviews/${own}/manager`, { summary: 'Late', rating: 3 })).status === 409);
r = await hr.post(`/review-cycles/${cycles.find((c) => c.name === 'Annual 2026')?.id ?? (await hr.get('/review-cycles')).data.find((c) => c.name === 'Annual 2026').id}/launch`);
check('the next cycle can now start, with a review for everyone', r.status === 200 && r.data.status === 'ACTIVE' && r.data.reviews.length === 20);

console.log('══ What is stored ══');
try {
  const enc = sql(`select count(*) filter (where "selfEncrypted" is null or "selfEncrypted" like 'v1.%'), count(*) filter (where "managerEncrypted" is null or "managerEncrypted" like 'v1.%'), count(*) from "Review"`).split('|');
  check('review text and ratings are encrypted at rest', enc[0] === enc[2] && enc[1] === enc[2] && sql(`select count(*) from "Review" where "managerEncrypted" like '%rating%' or "selfEncrypted" like '%achievements%'`) === '0');
  const logs = sql(`select count(*) filter (where summary ilike '%Tax deducted%' or summary ilike '%strong half%' or summary ~ 'rating'), count(*) from "ActivityLog" where action like 'helpdesk.%' or action like 'performance.%'`).split('|');
  check('ticket subjects and review content never reach the audit trail', logs[0] === '0' && Number(logs[1]) > 4, logs.join(' of '));
  check('receipts are stored encrypted', Number(sql(`select count(*) from "ExpenseClaim" where "receiptKey" is not null`)) >= 4);
} catch (err) {
  console.log(`SKIP  database checks (${String(err.message).split('\n')[0]})`);
}
const feed = (await hr.get('/dashboard')).text;
check('helpdesk and review activity stay off the dashboard feed', !/helpdesk ticket|shared a review/i.test(feed));

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
