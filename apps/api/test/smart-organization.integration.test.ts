import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { buildApp } from '../src/server.js';

const enabled = process.env.MEMODOCK_INTEGRATION_TESTS === '1';

test('smart views, related content, organization approval, review and evaluations', { skip: !enabled }, async () => {
  const app = await buildApp();
  const email = `organization-${randomUUID()}@example.com`;
  try {
    const register = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email, password: 'password123', displayName: 'Organization' }
    });
    assert.equal(register.statusCode, 201);
    const cookie = register.headers['set-cookie'];
    assert.ok(cookie);
    const sessionCookie = Array.isArray(cookie)
      ? cookie.map((value) => value.split(';')[0]).join('; ')
      : cookie.split(';')[0];
    const csrfToken = register.json().csrfToken;
    assert.ok(csrfToken);
    const writeHeaders = (extra: Record<string, string> = {}) => ({
      ...extra,
      cookie: sessionCookie,
      'x-csrf-token': csrfToken
    });
    const capture = async (title: string, body: string, idempotencyKey: string) => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/items',
        headers: writeHeaders({ 'idempotency-key': idempotencyKey }),
        payload: { title, body, contentFormat: 'markdown', sourceUrl: 'https://example.com/memodock' }
      });
      assert.equal(response.statusCode, 201);
      return response.json().item.id as string;
    };
    const itemId = await capture('MemoDock project', 'MemoDock architecture decisions. TODO: review the search index.', 'organization-item-1');
    const duplicateId = await capture('MemoDock project copy', 'MemoDock architecture decisions.', 'organization-item-2');

    const view = await app.inject({
      method: 'POST',
      url: '/api/v1/smart-views',
      headers: writeHeaders(),
      payload: { name: 'MemoDock notes', query: { q: 'MemoDock', in: 'all', type: 'note' } }
    });
    assert.equal(view.statusCode, 201);
    const viewId = view.json().view.id;
    const viewItems = await app.inject({
      method: 'GET',
      url: `/api/v1/smart-views/${viewId}/items`,
      headers: writeHeaders()
    });
    assert.equal(viewItems.statusCode, 200);
    assert.equal(viewItems.json().items.length, 2);

    const related = await app.inject({
      method: 'GET',
      url: `/api/v1/items/${itemId}/related`,
      headers: writeHeaders()
    });
    assert.equal(related.statusCode, 200);
    assert.equal(related.json().duplicates.some((item: { id: string }) => item.id === duplicateId), true);
    const relation = await app.inject({
      method: 'POST',
      url: `/api/v1/items/${itemId}/relations`,
      headers: writeHeaders(),
      payload: { toItemId: duplicateId, relationType: 'reference' }
    });
    assert.equal(relation.statusCode, 200);

    const preview = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/organize/preview',
      headers: writeHeaders(),
      payload: { itemId }
    });
    assert.equal(preview.statusCode, 200);
    const suggestionId = preview.json().suggestion.id;
    assert.equal(preview.json().suggestion.status, 'pending');

    const committed = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/organize/commit',
      headers: writeHeaders(),
      payload: { suggestionId, fields: ['summary', 'tags', 'topics', 'entities', 'actionItems'] }
    });
    assert.equal(committed.statusCode, 200);
    assert.ok(committed.json().item.aiSummary);
    assert.ok(committed.json().item.topics.length > 0);

    const itemDetails = await app.inject({
      method: 'GET',
      url: `/api/v1/items/${itemId}`,
      headers: writeHeaders()
    });
    assert.equal(itemDetails.statusCode, 200);
    assert.equal(itemDetails.json().actionItems.length, 1);
    assert.equal(itemDetails.json().entities.length > 0, true);

    const reverted = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/organize/revert',
      headers: writeHeaders(),
      payload: { suggestionId }
    });
    assert.equal(reverted.statusCode, 200);

    const favorite = await app.inject({
      method: 'POST',
      url: `/api/v1/items/${itemId}/favorite`,
      headers: writeHeaders(),
      payload: { value: true }
    });
    assert.equal(favorite.statusCode, 200);
    const highlight = await app.inject({
      method: 'POST',
      url: `/api/v1/items/${itemId}/highlights`,
      headers: writeHeaders(),
      payload: { quote: 'MemoDock architecture decisions', locator: { position: 0 } }
    });
    assert.equal(highlight.statusCode, 201);
    const builtQueue = await app.inject({
      method: 'POST',
      url: '/api/v1/review/queue/build',
      headers: writeHeaders(),
      payload: { queueType: 'review' }
    });
    assert.equal(builtQueue.statusCode, 200);
    assert.equal(builtQueue.json().queued, 1);
    const queue = await app.inject({
      method: 'GET',
      url: '/api/v1/review/queue',
      headers: writeHeaders()
    });
    assert.equal(queue.statusCode, 200);
    assert.equal(queue.json().queue.length, 1);

    const set = await app.inject({
      method: 'POST',
      url: '/api/v1/evaluations/sets',
      headers: writeHeaders(),
      payload: { name: 'Personal retrieval set' }
    });
    assert.equal(set.statusCode, 201);
    const setId = set.json().set.id;
    const importedSet = await app.inject({
      method: 'POST',
      url: '/api/v1/evaluations/sets/import',
      headers: writeHeaders(),
      payload: { name: 'Imported set', questions: [{ question: 'What is MemoDock?', expectedItemIds: [itemId] }] }
    });
    assert.equal(importedSet.statusCode, 201);
    assert.equal(importedSet.json().imported, 1);
    const question = await app.inject({
      method: 'POST',
      url: `/api/v1/evaluations/sets/${setId}/questions`,
      headers: writeHeaders(),
      payload: { question: 'What is the MemoDock architecture?', expectedItemIds: [itemId] }
    });
    assert.equal(question.statusCode, 201);
    const run = await app.inject({
      method: 'POST',
      url: '/api/v1/evaluations/runs',
      headers: writeHeaders(),
      payload: { setId }
    });
    assert.equal(run.statusCode, 200);
    assert.equal(run.json().metrics.questionCount, 1);
    assert.equal(run.json().metrics.recallAt10 > 0, true);
    const feedback = await app.inject({
      method: 'POST',
      url: '/api/v1/feedback',
      headers: writeHeaders(),
      payload: { itemId, eventType: 'helpful' }
    });
    assert.equal(feedback.statusCode, 201);
  } finally {
    await app.close();
  }
});
