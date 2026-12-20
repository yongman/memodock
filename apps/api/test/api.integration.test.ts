import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { buildApp } from '../src/server.js';

const enabled = process.env.MEMODOCK_INTEGRATION_TESTS === '1';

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
    const sessionCookie = Array.isArray(cookie) ? cookie[0].split(';')[0] : cookie.split(';')[0];

    const invalidCapture = await app.inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: { cookie: sessionCookie },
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
      headers: { cookie: sessionCookie, 'idempotency-key': 'integration-idempotency-1' },
      payload
    });
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: { cookie: sessionCookie, 'idempotency-key': 'integration-idempotency-1' },
      payload
    });
    assert.equal(first.statusCode, 201);
    assert.equal(second.statusCode, 200);
    const itemId = first.json().item.id;
    assert.equal(second.json().item.id, itemId);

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

    const answer = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/ask',
      headers: { cookie: sessionCookie },
      payload: { question: '这条资料的 URL 是什么？', view: 'all' }
    });
    assert.equal(answer.statusCode, 200);
    assert.equal(answer.json().message.citations[0].itemId, itemId);

    const deleted = await app.inject({
      method: 'DELETE',
      url: `/api/v1/items/${itemId}`,
      headers: { cookie: sessionCookie }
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
