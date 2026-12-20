import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { buildApp } from '../src/server.js';
import { pool } from '../src/db.js';

const enabled = process.env.MEMODOCK_INTEGRATION_TESTS === '1';

function sessionCookie(response: { headers: Record<string, string | string[] | undefined> }) {
  const cookie = response.headers['set-cookie'];
  assert.ok(cookie);
  return Array.isArray(cookie)
    ? cookie.map((value) => value.split(';')[0]).join('; ')
    : cookie.split(';')[0];
}

async function register(app: Awaited<ReturnType<typeof buildApp>>, displayName: string) {
  const email = `${displayName.toLowerCase()}-${randomUUID()}@example.com`;
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'StrongPassword123', displayName }
  });
  assert.equal(response.statusCode, 201);
  return { email, cookie: sessionCookie(response), csrfToken: response.json().csrfToken as string };
}

test('privacy, API token scopes and sharing boundaries are enforceable', { skip: !enabled }, async () => {
  const app = await buildApp();
  const owner = await register(app, 'Owner');
  const recipient = await register(app, 'Recipient');

  try {
    const provider = await app.inject({
      method: 'PUT',
      url: '/api/v1/settings/providers/openai-compatible',
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
      payload: {
        model: 'chat-model',
        embeddingModel: 'embedding-model',
        embeddingVersion: '2026-01',
        apiKey: 'provider-secret-that-must-not-leak',
        isDefault: true
      }
    });
    assert.equal(provider.statusCode, 200);
    assert.equal(provider.json().provider.hasApiKey, true);
    assert.doesNotMatch(provider.body, /provider-secret-that-must-not-leak/);

    const providerList = await app.inject({
      method: 'GET',
      url: '/api/v1/settings/providers',
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken }
    });
    assert.equal(providerList.statusCode, 200);
    assert.doesNotMatch(providerList.body, /provider-secret-that-must-not-leak/);

    const policy = await app.inject({
      method: 'PUT',
      url: '/api/v1/settings/privacy',
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
      payload: {
        cloudAllowed: false,
        localFirst: false,
        cloudContentScope: 'standard_only',
        defaultPrivacyClass: 'local_only'
      }
    });
    assert.equal(policy.statusCode, 200);

    const item = await app.inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
      payload: { title: 'Sensitive note', body: 'Private evidence', privacyClass: 'local_only' }
    });
    assert.equal(item.statusCode, 201);
    const itemId = item.json().item.id;

    const answer = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/ask',
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
      payload: { question: 'What is in the note?', view: 'all' }
    });
    assert.equal(answer.statusCode, 200);
    assert.equal(answer.json().processing.channel, 'local');
    assert.equal(answer.json().processing.cloudAllowed, false);
    assert.equal(answer.json().message.processingMetadata.channel, 'local');

    const tokenResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/settings/api-tokens',
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
      payload: { name: 'Read-only integration', scopes: ['items:read'] }
    });
    assert.equal(tokenResponse.statusCode, 201);
    const token = tokenResponse.json().token;
    assert.match(token, /^md_[a-f0-9]{64}$/);

    const tokenRead = await app.inject({
      method: 'GET',
      url: '/api/v1/items?view=all',
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(tokenRead.statusCode, 200);

    const tokenWrite = await app.inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: { authorization: `Bearer ${token}` },
      payload: { body: 'Should be rejected' }
    });
    assert.equal(tokenWrite.statusCode, 403);

    const sharingState = await app.inject({
      method: 'GET',
      url: `/api/v1/items/${itemId}/share`,
      headers: { cookie: owner.cookie }
    });
    assert.equal(sharingState.statusCode, 200);
    assert.equal(sharingState.json().enabled, false);

    const share = await app.inject({
      method: 'POST',
      url: `/api/v1/items/${itemId}/share`,
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
      payload: {}
    });
    assert.equal(share.statusCode, 201);
    const shareUrl = share.json().share.shareUrl as string;
    const shareToken = shareUrl.split('/').pop();
    assert.match(shareToken, /^mds_[a-f0-9]{64}$/);

    const publicRead = await app.inject({ method: 'GET', url: `/api/v1/public/shares/${shareToken}` });
    assert.equal(publicRead.statusCode, 200);
    assert.equal(publicRead.json().share.id, itemId);
    assert.equal(publicRead.json().share.title, 'Sensitive note');
    assert.equal(publicRead.json().share.ownerEmail, undefined);

    const revoked = await app.inject({
      method: 'DELETE',
      url: `/api/v1/items/${itemId}/share`,
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken }
    });
    assert.equal(revoked.statusCode, 204);
    const revokedRead = await app.inject({ method: 'GET', url: `/api/v1/public/shares/${shareToken}` });
    assert.equal(revokedRead.statusCode, 404);

    const privateShare = await app.inject({
      method: 'POST',
      url: `/api/v1/items/${itemId}/shares`,
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
      payload: { granteeEmail: recipient.email, permission: 'read' }
    });
    assert.equal(privateShare.statusCode, 201);

    const recipientItems = await app.inject({
      method: 'GET',
      url: '/api/v1/shared-items',
      headers: { cookie: recipient.cookie }
    });
    assert.equal(recipientItems.statusCode, 200);
    assert.equal(recipientItems.json().items[0].id, itemId);
    assert.equal(recipientItems.json().items[0].ownerEmail, owner.email);

    const deleted = await app.inject({
      method: 'DELETE',
      url: '/api/v1/auth/account',
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
      payload: { password: 'StrongPassword123', confirmEmail: owner.email }
    });
    assert.equal(deleted.statusCode, 204);

    const afterDelete = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: owner.cookie }
    });
    assert.equal(afterDelete.statusCode, 401);

    const deletedUser = await pool.query(
      `SELECT count(*)::int AS count FROM users WHERE email = $1`,
      [owner.email]
    );
    assert.equal(deletedUser.rows[0].count, 0);
  } finally {
    await pool.query('DELETE FROM users WHERE email IN ($1, $2)', [owner.email, recipient.email]);
    await app.close();
  }
});
