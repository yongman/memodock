import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const base = (process.env.SMOKE_BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
let cookie = '';
let csrfToken = '';
async function request(path, options = {}) {
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}),
      cookie,
      ...options.headers
    },
    signal: AbortSignal.timeout(40_000)
  });
  const text = await response.text();
  assert.ok(response.ok, `${path}: HTTP ${response.status} ${text.slice(0, 300)}`);
  return { response, data: text ? JSON.parse(text) : null };
}

await request('/healthz');
const web = await fetch(base);
assert.equal(web.status, 200);
assert.match(await web.text(), /<html/);
const id = randomUUID();
const registered = await request('/api/v1/auth/register', {
  method: 'POST', body: JSON.stringify({ email: `smoke-${id}@example.invalid`, password: randomUUID(), displayName: 'Compose smoke' })
});
const setCookies = typeof registered.response.headers.getSetCookie === 'function'
  ? registered.response.headers.getSetCookie()
  : (registered.response.headers.get('set-cookie') ?? '').split(/,(?=[^;]+?=)/);
cookie = setCookies.map((value) => value.split(';')[0]).join('; ');
assert.ok(cookie, 'Session cookies missing');
csrfToken = registered.data.csrfToken;
assert.ok(csrfToken, 'CSRF token missing');
const payload = { title: `Compose ${id}`, body: `部署验证 中文 code 1274 smoke-${id}`, contentFormat: 'markdown' };
const capture = () => request('/api/v1/items', {
  method: 'POST', headers: { 'idempotency-key': id }, body: JSON.stringify(payload)
});
const first = await capture();
const again = await capture();
assert.equal(first.data.item.id, again.data.item.id);
const itemId = first.data.item.id;
const search = await request(`/api/v1/search?q=${id}&view=all`);
assert.ok(search.data.items.some(item => item.id === itemId), 'Capture missing from search');
const answer = await request('/api/v1/ai/ask', {
  method: 'POST', body: JSON.stringify({ question: id, view: 'all' })
});
assert.ok(answer.data.message.citations.some(citation => citation.itemId === itemId));
await request(`/api/v1/items/${itemId}`, { method: 'DELETE' });
const deleted = await request(`/api/v1/search?q=${id}&view=all`);
assert.ok(!deleted.data.items.some(item => item.id === itemId));
console.log('PASS: Web, DB readiness, registration/cookie, capture, idempotency, hybrid search, citation and deletion through same-origin proxy.');
console.log('Smoke creates an isolated account; run only on a test instance.');
