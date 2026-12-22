import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { strFromU8, unzipSync } from 'fflate';
import { makeCapturePayload, toApiItemRequest } from '../../../extension/src/common.js';
import { buildApp } from '../src/server.js';
import { pool } from '../src/db.js';

const enabled = process.env.MEMODOCK_INTEGRATION_TESTS === '1';

test('undated clipper entries can be replayed from the queue without duplicates', { skip: !enabled }, async () => {
  const app = await buildApp();
  const email = `clipper-${randomUUID()}@example.com`;
  try {
    const register = await app.inject({
      method: 'POST', url: '/api/v1/auth/register', payload: { email, password: 'password1234' }
    });
    assert.equal(register.statusCode, 201);
    const cookie = register.cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
    const token = await app.inject({
      method: 'POST', url: '/api/v1/settings/api-tokens',
      headers: { cookie, 'x-csrf-token': register.json().csrfToken },
      payload: { name: 'Clipper', scopes: ['items:write'] }
    });
    assert.equal(token.statusCode, 201);
    const authorization = `Bearer ${token.json().token}`;
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { authorization } });
    assert.equal(me.statusCode, 200);

    for (const captureMethod of ['url', 'page', 'selection']) {
      const queued = await makeCapturePayload({
        url: 'https://example.com/', title: 'Example Domain',
        content: captureMethod === 'page' ? 'Example page body' : '',
        selection_text: captureMethod === 'selection' ? 'Example' : ''
      }, { captureMethod });
      const payload = toApiItemRequest({ ...queued, published_at: null });
      const headers = { authorization, 'x-csrf-token': me.json().csrfToken, 'idempotency-key': queued.idempotency_key };
      const upload = () => app.inject({ method: 'POST', url: '/api/v1/items', headers, payload });
      const first = await upload();
      assert.equal(first.statusCode, 201, first.body);
      assert.equal(first.json().item.captureMethod, captureMethod);
      assert.equal(first.json().item.sourcePublishedAt, null);
      const retry = await upload();
      assert.equal(retry.statusCode, 200);
      assert.equal(retry.json().item.id, first.json().item.id);
    }
  } finally {
    await pool.query('DELETE FROM users WHERE email = $1', [email]);
    await app.close();
  }
});

test('API capture, idempotency, hybrid search, citations and deletion cleanup', { skip: !enabled }, async () => {
  const app = await buildApp();
  const email = `integration-${randomUUID()}@example.com`;
  try {
    const register = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email, password: 'password1234', displayName: 'Integration' }
    });
    assert.equal(register.statusCode, 201);
    const cookie = register.headers['set-cookie'];
    assert.ok(cookie);
    const sessionCookie = Array.isArray(cookie)
      ? cookie.map((value) => value.split(';')[0]).join('; ')
      : cookie.split(';')[0];
    const csrfToken = register.json().csrfToken;
    assert.ok(csrfToken);

    const csrfRejected = await app.inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: { cookie: sessionCookie },
      payload: { title: 'cross-site write', body: 'must be rejected' }
    });
    assert.equal(csrfRejected.statusCode, 403);
    assert.equal(csrfRejected.json().error.code, 'csrf_invalid');

    const invalidCapture = await app.inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: { cookie: sessionCookie, 'x-csrf-token': csrfToken },
      payload: { title: 'missing body' }
    });
    assert.equal(invalidCapture.statusCode, 400);
    assert.equal(invalidCapture.json().error.code, 'validation_error');
    assert.match(invalidCapture.json().error.message, /validation/i);

    const payload = {
      title: 'Integration URL note',
      body: '中文资料 with code and https://integration.example/reference',
      contentFormat: 'markdown',
      sourceUrl: 'https://integration.example/reference#part'
    };
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: { cookie: sessionCookie, 'x-csrf-token': csrfToken, 'idempotency-key': 'integration-idempotency-1' },
      payload
    });
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: { cookie: sessionCookie, 'x-csrf-token': csrfToken, 'idempotency-key': 'integration-idempotency-1' },
      payload
    });
    assert.equal(first.statusCode, 201);
    assert.equal(second.statusCode, 200);
    const itemId = first.json().item.id;
    assert.equal(second.json().item.id, itemId);

    const boundary = 'memodock-security-test';
    const multipartBody = Buffer.from([
      `--${boundary}`,
      'Content-Disposition: form-data; name="file"; filename="evil.svg"',
      'Content-Type: image/svg+xml',
      '',
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      `--${boundary}--`,
      ''
    ].join('\r\n'));
    const uploaded = await app.inject({
      method: 'POST',
      url: `/api/v1/items/${itemId}/attachments`,
      headers: {
        cookie: sessionCookie,
        'x-csrf-token': csrfToken,
        'content-type': `multipart/form-data; boundary=${boundary}`
      },
      payload: multipartBody
    });
    assert.equal(uploaded.statusCode, 201);
    assert.equal(uploaded.json().attachment.contentType, 'application/octet-stream');
    const attachmentId = uploaded.json().attachment.id;
    const downloaded = await app.inject({
      method: 'GET',
      url: `/api/v1/attachments/${attachmentId}/download`,
      headers: { cookie: sessionCookie }
    });
    assert.equal(downloaded.statusCode, 200);
    assert.equal(downloaded.headers['content-type'], 'application/octet-stream');
    assert.equal(downloaded.headers['content-disposition']?.startsWith('attachment;'), true);
    assert.equal(downloaded.headers['x-content-type-options'], 'nosniff');

    const ssrfRejected = await app.inject({
      method: 'PUT',
      url: '/api/v1/settings/providers/openai-compatible',
      headers: { cookie: sessionCookie, 'x-csrf-token': csrfToken },
      payload: { baseUrl: 'http://api:4000', model: 'test' }
    });
    assert.equal(ssrfRejected.statusCode, 400);
    assert.equal(ssrfRejected.json().error.code, 'unsafe_provider_url');

    const search = await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=reference&view=all',
      headers: { cookie: sessionCookie }
    });
    assert.equal(search.statusCode, 200);
    assert.equal(search.json().items[0].id, itemId);

    const zipExport = await app.inject({
      method: 'GET',
      url: '/api/v1/export?format=zip',
      headers: { cookie: sessionCookie }
    });
    assert.equal(zipExport.statusCode, 200);
    assert.equal(zipExport.headers['content-type'], 'application/zip');
    assert.deepEqual([...zipExport.rawPayload.subarray(0, 2)], [0x50, 0x4b]);
    const originalMarkdown = strFromU8(unzipSync(zipExport.rawPayload)['memodock.md']);
    assert.ok(originalMarkdown.includes(`来源：${payload.sourceUrl}\n创建时间：`));

    const backup = await app.inject({
      method: 'GET',
      url: '/api/v1/account/backup?format=zip&language=en',
      headers: { cookie: sessionCookie }
    });
    assert.equal(backup.statusCode, 200);
    const files = unzipSync(backup.rawPayload);
    const markdown = strFromU8(files['memodock.md']);
    assert.equal(markdown, originalMarkdown.replace('来源：', 'Source: ').replace('创建时间：', 'Created: '));
    assert.ok(markdown.endsWith(payload.body));
    assert.equal(JSON.parse(strFromU8(files['memodock.json'])).items[0].body, payload.body);

    const answer = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/ask',
      headers: { cookie: sessionCookie, 'x-csrf-token': csrfToken },
      payload: { question: '这条资料的 URL 是什么？', view: 'all' }
    });
    assert.equal(answer.statusCode, 200);
    assert.equal(answer.json().message.citations[0].itemId, itemId);

    const deleted = await app.inject({
      method: 'DELETE',
      url: `/api/v1/items/${itemId}`,
      headers: { cookie: sessionCookie, 'x-csrf-token': csrfToken }
    });
    assert.equal(deleted.statusCode, 204);

    const afterDelete = await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=reference&view=all',
      headers: { cookie: sessionCookie }
    });
    assert.equal(afterDelete.statusCode, 200);
    assert.equal(afterDelete.json().items.length, 0);
  } finally {
    await app.close();
  }
});
