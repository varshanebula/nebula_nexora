/**
 * End-to-end check of documents attached to policies: who may attach and read them,
 * and that a file cannot change under a version people have already accepted.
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
  const parse = async (r) => {
    const buffer = Buffer.from(await r.arrayBuffer());
    let data = null;
    try { data = JSON.parse(buffer.toString('utf8')); } catch { data = null; }
    return { status: r.status, data, buffer, type: r.headers.get('content-type') ?? '', csp: r.headers.get('content-security-policy') ?? '', message: data?.error?.message ?? '' };
  };
  const call = async (method, p, body) => parse(await fetch(BASE + p, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }));
  const upload = async (p, bytes, filename, type) => {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type }), filename);
    return parse(await fetch(BASE + p, { method: 'POST', headers: { cookie }, body: form }));
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), put: (p, b) => call('PUT', p, b), del: (p) => call('DELETE', p), upload };
}
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const PDF2 = Buffer.concat([PDF, Buffer.from('% second edition\n')]);

const [hr, dev, vikram] = await Promise.all(['ananya.krishnan', 'dev.malhotra', 'vikram.desai'].map(login));
const body = 'Book economy for flights under four hours. Claims need a receipt. The full policy is attached.';
let r = await hr.post('/policies', { title: 'Travel policy', body });
const id = r.data.id;
const mine = async (who = dev) => (await who.get('/policies')).data.items.find((p) => p.id === id);
check('a new policy has no document attached', r.status === 201 && (await mine()).file === null && (await dev.get(`/policies/${id}/file`)).status === 404);

console.log('── Attaching ──');
check('an employee cannot attach a document', (await dev.upload(`/policies/${id}/file`, PDF, 'travel.pdf', 'application/pdf')).status === 403);
check('nor can a manager', (await vikram.upload(`/policies/${id}/file`, PDF, 'travel.pdf', 'application/pdf')).status === 403);
check('only a PDF is accepted', (await hr.upload(`/policies/${id}/file`, Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'travel.png', 'image/png')).status === 400);
check('a file that only claims to be a PDF is refused', (await hr.upload(`/policies/${id}/file`, Buffer.from('<html>hello</html>'), 'travel.pdf', 'application/pdf')).status === 400);
check('an empty file is refused', (await hr.upload(`/policies/${id}/file`, Buffer.alloc(0), 'travel.pdf', 'application/pdf')).status === 400);
r = await hr.upload(`/policies/${id}/file`, PDF, 'Travel policy 2026.pdf', 'application/pdf');
check('people operations attach the document', r.status === 200 && r.data.file.name === 'Travel policy 2026.pdf' && r.data.file.size === PDF.length, `${r.status} ${r.message}`);
check('the publisher\'s list shows it', (await hr.get('/policies/admin')).data.items.find((p) => p.id === id).file?.name === 'Travel policy 2026.pdf');

console.log('── Reading ──');
let p = await mine();
check('everyone sees that a document is attached', p.file?.name === 'Travel policy 2026.pdf' && !JSON.stringify(p).includes('fileKey'));
r = await dev.get(`/policies/${id}/file`);
check('…and can open exactly what was uploaded', r.status === 200 && r.type.includes('application/pdf') && r.buffer.equals(PDF));
check('it is served so that nothing in it can run', r.csp.includes('sandbox') && r.csp.includes("default-src 'none'"));

console.log('── A file is part of the version ──');
r = await hr.upload(`/policies/${id}/file`, PDF2, 'travel-v1b.pdf', 'application/pdf');
check('it can be replaced while nobody has accepted the version', r.status === 200 && (await dev.get(`/policies/${id}/file`)).buffer.equals(PDF2));
check('an employee accepts the policy', (await dev.post(`/policies/${id}/acknowledge`, { version: 1 })).status === 200 && !!(await mine()).acknowledgedAt);
r = await hr.upload(`/policies/${id}/file`, PDF, 'travel-sneaky.pdf', 'application/pdf');
check('after that the document cannot be swapped', r.status === 409 && /new version/.test(r.message) && (await dev.get(`/policies/${id}/file`)).buffer.equals(PDF2));
check('…or removed', (await hr.del(`/policies/${id}/file`)).status === 409 && (await mine()).file !== null);
r = await hr.put(`/policies/${id}`, { title: 'Travel policy', body, newVersion: true });
check('people operations publish a new version', r.status === 200 && r.data.version === 2);
r = await hr.upload(`/policies/${id}/file`, PDF, 'travel-v2.pdf', 'application/pdf');
p = await mine();
check('the new version takes a new document, and people are asked to accept again', r.status === 200 && p.file.name === 'travel-v2.pdf' && p.version === 2 && p.acknowledgedAt === null && p.acceptedOlderVersion);
check('an employee cannot remove it', (await dev.del(`/policies/${id}/file`)).status === 403);
check('it can be removed while nobody has accepted the new version', (await hr.del(`/policies/${id}/file`)).status === 204 && (await mine()).file === null && (await dev.get(`/policies/${id}/file`)).status === 404);

console.log('── Withdrawn policies ──');
await hr.upload(`/policies/${id}/file`, PDF, 'travel-v2.pdf', 'application/pdf');
await hr.put(`/policies/${id}`, { title: 'Travel policy', body, isActive: false });
check('a withdrawn policy\'s document is closed to employees', (await dev.get(`/policies/${id}/file`)).status === 404);
check('…but its publishers can still open it', (await hr.get(`/policies/${id}/file`)).status === 200);
check('another organisation\'s or unknown policy gives nothing away', (await dev.get('/policies/nope/file')).status === 404);

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
