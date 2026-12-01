/**
 * End-to-end check of what leaves payroll: the bank file, the provident fund,
 * ESI and tax files, payslip PDFs, the yearly tax statement and Form 16.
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
  const parse = async (r) => {
    const bytes = Buffer.from(await r.arrayBuffer());
    const text = bytes.toString('utf8');
    let data = null;
    try { data = JSON.parse(text); } catch { data = null; }
    return { status: r.status, data, text, bytes, type: r.headers.get('content-type') ?? '', disposition: r.headers.get('content-disposition') ?? '', cache: r.headers.get('cache-control') ?? '', message: data?.error?.message ?? '', fields: data?.error?.details?.fields ?? {} };
  };
  const call = async (method, p, body) => parse(await fetch(BASE + p, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }));
  const upload = async (p, bytes, filename, type) => {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type }), filename);
    return parse(await fetch(BASE + p, { method: 'POST', headers: { cookie }, body: form }));
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), put: (p, b) => call('PUT', p, b), del: (p) => call('DELETE', p), upload };
}
const sql = (q) => execFileSync('docker', ['exec', 'nexora-postgres-1', 'psql', '-U', 'nexora', '-d', 'nexora', '-At', '-c', q], { encoding: 'utf8' }).trim();
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
/** Parses the quoted CSV these files use. */
const rowsOf = (text) => text.trim().split('\r\n').map((line) => [...line.matchAll(/"((?:[^"]|"")*)"|([^,]+)/g)].map((m) => (m[1] ?? m[2]).replace(/""/g, '"')));
const isPdf = (r) => r.status === 200 && r.type === 'application/pdf' && r.bytes.subarray(0, 5).toString('latin1') === '%PDF-' && r.bytes.length > 1500;

const [payroll, admin, hr, dev, aditi] = await Promise.all(['gaurav.sinha', 'meera.nair', 'ananya.krishnan', 'dev.malhotra', 'aditi.rao'].map(login));
const everyone = (await payroll.get('/employees?pageSize=100')).data.items;
const emp = (name) => everyone.find((e) => e.fullName === name);
const runs = (await payroll.get('/payroll/runs')).data;
const paid = runs.items.find((r) => r.status === 'PAID');
const run = (await payroll.get(`/payroll/runs/${paid.id}`)).data;
const O = `/payroll/runs/${paid.id}/outputs`;
const fy = (() => { const [y, m] = run.month.split('-').map(Number); const s = m >= 4 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; })();

console.log('── What each file will hold ──');
let out = (await payroll.get(O)).data;
const file = (kind) => out.files.find((f) => f.kind === kind);
check('a paid run offers six files', out.available && out.files.length === 6 && out.files.every((f) => f.fileName.includes(run.month)));
check('everyone in the run is either in the bank file or named as left out', file('BANK').people + file('BANK').leftOut.length === run.headcount && file('BANK').people > 10);
check('people without a verified bank account are left out, with the reason', ['Harsh Vardhan', 'Tenzin Dorji'].every((n) => file('BANK').leftOut.some((x) => x.name.startsWith(n.split(' ')[0]) && x.reason === 'No verified bank account')), JSON.stringify(file('BANK').leftOut));
check('…so the bank total is less than the run total', file('BANK').total > 0 && file('BANK').total < run.totals.net);
check('people with no UAN are left out of the provident fund return', file('PF').leftOut.length === 1 && file('PF').leftOut[0].name === 'Manish Tiwari' && file('PF').leftOut[0].reason === 'No UAN recorded' && file('PF').people > 5, JSON.stringify(file('PF').leftOut));
check('the register covers everyone and matches the run', file('REGISTER').people === run.headcount && Math.abs(file('REGISTER').total - run.totals.net) < 0.01);
check('missing PANs are called out, not hidden', file('TDS').people > 0 && file('TDS').warnings.some((w) => /no verified PAN/.test(w)));
check('the summary carries no account or tax numbers', !/50100\d{6}|1009\d{8}/.test(JSON.stringify(out)));
check('People Operations cannot produce the files', (await hr.get(O)).status === 403 && (await hr.get(`${O}/bank`)).status === 403);
check('nor can an employee', (await dev.get(O)).status === 403 && (await dev.get(`${O}/register`)).status === 403);
check('an unknown file is refused', (await payroll.get(`${O}/everything`)).status === 400);

console.log('── Bank file ──');
let r = await payroll.get(`${O}/bank`);
let rows = rowsOf(r.text);
check('it downloads as a CSV attachment that is never cached', r.status === 200 && r.type.startsWith('text/csv') && r.disposition === `attachment; filename="bank-transfer-${run.month}.csv"` && r.cache.includes('no-store'));
check('one row per person paid, under a header', rows.length === file('BANK').people + 1 && rows[0].join('|') === 'Beneficiary name|Account number|IFSC|Amount|Narration|Employee ID');
check('rows carry the verified account, IFSC and take-home pay', rows.slice(1).every((x) => /^\d{9,18}$/.test(x[1]) && /^[A-Z]{4}0[A-Z0-9]{6}$/.test(x[2]) && Number(x[3]) > 0 && x[4].startsWith('Salary ')));
check('the amounts add up to the total shown', Math.abs(rows.slice(1).reduce((n, x) => n + Number(x[3]), 0) - file('BANK').total) < 0.01);
check('nobody left out appears in it', !r.text.includes('Harsh') && !r.text.includes('Tenzin'));
const devSlip = run.payslips.find((p) => p.employee.name === 'Dev Malhotra');
check('a row matches that person\'s payslip', Number(rows.find((x) => x[0] === 'Dev Malhotra')[3]) === devSlip.net);

console.log('── Provident fund, ESI and tax files ──');
r = await payroll.get(`${O}/pf`);
const ecr = r.text.trim().split('\r\n').map((l) => l.split('#~#'));
check('the provident fund return is the portal\'s text format', r.status === 200 && r.type.startsWith('text/plain') && r.disposition.includes(`pf-ecr-${run.month}.txt`) && ecr.length === file('PF').people && ecr.every((x) => x.length === 11 && /^\d{12}$/.test(x[0]) && x[1] === x[1].toUpperCase()));
const capped = ecr.filter((x) => x[3] === '15000');
check('contributions on capped wages split into pension and provident fund', capped.length > 5 && capped.every((x) => x[4] === '15000' && x[6] === '1800' && x[7] === '1250' && x[8] === '550'), JSON.stringify(capped[0]));
check('…and add up to the total shown', ecr.reduce((n, x) => n + Number(x[6]) + Number(x[7]) + Number(x[8]), 0) === file('PF').total);
check('nobody without a UAN is in it', !r.text.includes('MANISH'));

r = await payroll.get(`${O}/esi`);
rows = rowsOf(r.text);
check('the ESI file lists the insured person with days and wages', r.status === 200 && rows.length === 2 && rows[0][0] === 'IP Number' && rows[1][0] === '5300123456' && rows[1][1].startsWith('Harsh') && Number(rows[1][2]) > 0 && Number(rows[1][3]) > 0, r.text.slice(0, 200));
r = await payroll.get(`${O}/pt`);
rows = rowsOf(r.text);
check('professional tax is listed by state', r.status === 200 && rows[0][2] === 'State' && rows.length === file('PT').people + 1 && rows.slice(1).some((x) => x[2] === 'Karnataka') && rows.slice(1).every((x) => x[2] !== 'Not recorded'), r.text.slice(0, 300));
check('…and adds up', Math.abs(rows.slice(1).reduce((n, x) => n + Number(x[4]) + Number(x[5]) + Number(x[6]), 0) - file('PT').total) < 0.01);
r = await payroll.get(`${O}/tds`);
rows = rowsOf(r.text);
check('the tax file gives a PAN only where one is verified', r.status === 200 && rows.slice(1).some((x) => /^[A-Z]{5}\d{4}[A-Z]$/.test(x[2])) && rows.slice(1).some((x) => x[2] === 'PAN not verified') && rows.slice(1).every((x) => Number(x[5]) > 0 && ['Old', 'New'].includes(x[3])), JSON.stringify(rows.slice(0, 3)));
r = await payroll.get(`${O}/register`);
rows = rowsOf(r.text);
check('the register has a column for every payslip line', rows.length === run.headcount + 1 && ['Basic pay', 'Gross pay', 'Income tax (TDS)', 'Take-home pay', 'Provident fund (employer)'].every((c) => rows[0].includes(c)));
const col = rows[0].indexOf('Take-home pay');
check('…and its take-home column matches each payslip', run.payslips.every((p) => Number(rows.find((x) => x[1] === p.employee.name)?.[col]) === p.net));

console.log('── Every download is recorded, without amounts ──');
const logged = sql(`select metadata::text from "ActivityLog" where action = 'payroll.output_downloaded' order by "createdAt"`).split('\n');
check('six downloads were recorded', logged.length === 6 && logged.some((l) => l.includes('"BANK"')), logged.join(' | ').slice(0, 200));
check('the record names the file and the row count only', logged.every((l) => Object.keys(JSON.parse(l)).sort().join() === 'file,rows'));

console.log('── Nothing before approval ──');
r = await payroll.post('/payroll/runs', { month: runs.currentMonth });
const draft = r.data;
out = (await payroll.get(`/payroll/runs/${draft.id}/outputs`)).data;
check('a draft run offers no files and says why', r.status === 201 && out.available === false && /once the run is approved/.test(out.reason));
r = await payroll.get(`/payroll/runs/${draft.id}/outputs/bank`);
check('…and a download is refused', r.status === 409 && /once the run is approved/.test(r.message));
const draftSlip = draft.payslips.find((p) => p.employee.name === 'Dev Malhotra');
check('a draft payslip is not available to its employee as a PDF', (await dev.get(`/payroll/payslips/${draftSlip.id}/pdf`)).status === 404);
check('payroll can open the draft as a PDF', isPdf(await payroll.get(`/payroll/payslips/${draftSlip.id}/pdf`)));
await payroll.del(`/payroll/runs/${draft.id}`);
out = (await payroll.get(O)).data;

console.log('── Provident fund and ESI numbers ──');
let ids = (await payroll.get('/payroll/statutory-ids')).data;
const idOf = (list, name) => list.items.find((i) => i.employee.name === name);
check('payroll sees the numbers recorded, and who still needs one', ids.canEdit && /^\d{12}$/.test(idOf(ids, 'Dev Malhotra').uan) && idOf(ids, 'Manish Tiwari').needsUan && !idOf(ids, 'Manish Tiwari').hasUan && idOf(ids, 'Harsh Vardhan').needsEsiNumber && !idOf(ids, 'Dev Malhotra').needsEsiNumber, JSON.stringify(idOf(ids, 'Manish Tiwari')));
const hrIds = (await hr.get('/payroll/statutory-ids')).data;
check('People Operations see them masked and cannot change them', !hrIds.canEdit && /^•••• \d{4}$/.test(idOf(hrIds, 'Dev Malhotra').uan) && (await hr.put(`/payroll/statutory-ids/${emp('Manish Tiwari').id}`, { uan: '100912345678' })).status === 403);
check('an employee cannot see the list', (await dev.get('/payroll/statutory-ids')).status === 403);
r = await payroll.put(`/payroll/statutory-ids/${emp('Manish Tiwari').id}`, { uan: '12345', esiNumber: '' });
check('a UAN must be 12 digits', r.status === 400 && /12-digit/.test(r.fields.uan ?? ''), JSON.stringify(r.fields));
r = await payroll.put(`/payroll/statutory-ids/${emp('Manish Tiwari').id}`, { uan: idOf(ids, 'Dev Malhotra').uan, esiNumber: '' });
check('one UAN cannot belong to two people', r.status === 400 && /already recorded/.test(r.fields.uan ?? ''));
r = await payroll.put(`/payroll/statutory-ids/${emp('Manish Tiwari').id}`, { uan: '1009 8765 4321', esiNumber: '' });
out = (await payroll.get(O)).data;
check('recording a UAN brings that person into the return', r.status === 200 && r.data.uan === '100987654321' && file('PF').leftOut.length === 0);
r = await payroll.put(`/payroll/statutory-ids/${emp('Harsh Vardhan').id}`, { uan: idOf(ids, 'Harsh Vardhan').uan, esiNumber: '' });
out = (await payroll.get(O)).data;
check('removing an ESI number leaves that person out, with the reason', r.status === 200 && file('ESI').people === 0 && file('ESI').leftOut[0]?.reason === 'No ESI insurance number recorded');
r = await payroll.get(`${O}/esi`);
check('…and an empty file is not produced', r.status === 409 && /Nobody belongs/.test(r.message));
check('the numbers are stored encrypted', !/100987654321/.test(sql(`select "dataEncrypted" from "StatutoryId"`)));

console.log('── The organisation\'s registrations ──');
let employer = (await hr.get('/payroll/employer')).data;
check('anyone who sees payroll can read them', employer.tan === 'BLRH01234A' && employer.pfCode === 'KABLR0012345000' && employer.eps.rate === 8.33 && !employer.canEdit);
check('payroll cannot change them', (await payroll.put('/payroll/employer', { ...employer, tan: 'BLRH09999Z' })).status === 403);
r = await admin.put('/payroll/employer', { ...employer, tan: 'NOPE', pan: '123' });
check('a malformed TAN or PAN is refused', r.status === 400 && !!r.fields.tan && !!r.fields.pan, JSON.stringify(r.fields));
r = await admin.put('/payroll/employer', { ...employer, tan: '', esiCode: '' });
out = (await payroll.get(O)).data;
check('an administrator can clear a registration, and the files say what is missing', r.status === 200 && r.data.tan === '' && file('TDS').warnings.some((w) => /TAN is not recorded/.test(w)) && file('ESI').warnings.some((w) => /employer code is not recorded/.test(w)));
await admin.put('/payroll/employer', { ...employer });

console.log('── Payslip PDF ──');
r = await dev.get(`/payroll/payslips/${devSlip.id}/pdf`);
check('an employee downloads their own payslip as a PDF', isPdf(r) && /attachment; filename="payslip-\d{4}-\d{2}-[\w-]+\.pdf"/.test(r.disposition) && r.cache.includes('no-store'), `${r.status} ${r.type} ${r.disposition}`);
check('someone else\'s payslip is not found', (await aditi.get(`/payroll/payslips/${devSlip.id}/pdf`)).status === 404);
const viewsBefore = Number(sql(`select count(*) from "ActivityLog" where action = 'payroll.payslip_viewed'`));
check('payroll can download anyone\'s, and that is recorded', isPdf(await payroll.get(`/payroll/payslips/${devSlip.id}/pdf`)) && Number(sql(`select count(*) from "ActivityLog" where action = 'payroll.payslip_viewed'`)) === viewsBefore + 1);

console.log('── The year: tax statement and Form 16 ──');
const Y = '/payroll/tax/employees';
let years = (await dev.get(`${Y}/me/years`)).data;
check('an employee sees the financial years they were paid in', years.linked && !years.canUpload && years.items[0].financialYear === fy && years.items[0].payslips >= 1 && years.items[0].form16 === null, JSON.stringify(years));
r = await dev.get(`${Y}/me/statement/${fy}`);
check('they download a tax statement for the year', isPdf(r) && r.disposition.includes(`tax-statement-${fy}-`));
check('a year they were not paid in has none', (await dev.get(`${Y}/me/statement/2019-20`)).status === 404);
check('a malformed year is refused', (await dev.get(`${Y}/me/statement/2026-99`)).status === 400);
check('nobody else\'s statement or years are visible to an employee', (await aditi.get(`${Y}/${emp('Dev Malhotra').id}/statement/${fy}`)).status === 404 && (await aditi.get(`${Y}/${emp('Dev Malhotra').id}/years`)).status === 404);
r = await hr.get(`${Y}/${emp('Dev Malhotra').id}/statement/${fy}`);
check('payroll viewers can produce it, and that is recorded', isPdf(r) && sql(`select count(*) from "ActivityLog" where action = 'payroll.tax_statement_viewed'`) === '1');

const F = `${Y}/${emp('Dev Malhotra').id}/form16/${fy}`;
check('there is no Form 16 until one is uploaded', (await dev.get(`${Y}/me/form16/${fy}`)).status === 404);
check('an employee cannot upload one', (await dev.upload(`${Y}/me/form16/${fy}`, PDF, 'form16.pdf', 'application/pdf')).status === 403);
check('People Operations cannot upload one', (await hr.upload(F, PDF, 'form16.pdf', 'application/pdf')).status === 403);
r = await payroll.upload(F, Buffer.from('not a pdf'), 'form16.pdf', 'application/pdf');
check('a file that is not a PDF is refused', r.status === 400 && /not a PDF/.test(r.message));
r = await payroll.upload(F, PDF, 'form16.exe', 'application/pdf');
check('…as is the wrong extension', r.status === 400);
r = await payroll.upload(`${Y}/${emp('Dev Malhotra').id}/form16/2019-20`, PDF, 'form16.pdf', 'application/pdf');
check('a year the person was never paid in is refused', r.status === 409 && /no approved payslips in 2019-20/.test(r.message));
r = await payroll.upload(F, PDF, 'Form16 Dev Malhotra.pdf', 'application/pdf');
check('payroll uploads the issued Form 16', r.status === 200 && r.data.form16.name === 'Form16 Dev Malhotra.pdf' && r.data.form16.size === PDF.length, r.message);
years = (await dev.get(`${Y}/me/years`)).data;
check('the employee sees it and is told', years.items[0].form16?.name === 'Form16 Dev Malhotra.pdf' && sql(`select count(*) from "Notification" where title = 'Your Form 16 for ${fy} is available'`) === '1');
r = await dev.get(`${Y}/me/form16/${fy}`);
check('they download exactly the file that was uploaded', r.status === 200 && r.type === 'application/pdf' && r.bytes.equals(PDF) && r.disposition.includes('Form16 Dev Malhotra.pdf'));
check('another employee cannot', (await aditi.get(F)).status === 404);
check('a payroll viewer opening it is recorded', (await hr.get(F)).status === 200 && sql(`select count(*) from "ActivityLog" where action = 'payroll.form16_viewed'`) === '1');
check('the stored file is encrypted', !!sql(`select "fileKey" from "TaxCertificate"`) && !sql(`select "fileKey" from "TaxCertificate"`).includes('Form16'));
r = await payroll.upload(F, Buffer.concat([PDF, Buffer.from('\n%replacement')]), 'form16-corrected.pdf', 'application/pdf');
check('a corrected one replaces it', r.status === 200 && (await dev.get(`${Y}/me/years`)).data.items[0].form16.name === 'form16-corrected.pdf' && sql(`select count(*) from "TaxCertificate"`) === '1');
check('an employee cannot remove it', (await dev.del(`${Y}/me/form16/${fy}`)).status === 403);
check('payroll can, and then it is gone', (await payroll.del(F)).status === 204 && (await dev.get(`${Y}/me/form16/${fy}`)).status === 404 && (await payroll.del(F)).status === 404);

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
