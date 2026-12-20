import test from 'node:test';
import assert from 'node:assert/strict';
import { createClientId } from '../apps/web/src/client-id.ts';

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test('uses the native UUID method when available', () => {
  assert.equal(createClientId({ randomUUID: () => 'native-id' }), 'native-id');
});

test('creates a v4 UUID without the secure-context-only randomUUID method', () => {
  const source = { getRandomValues: (bytes) => bytes.fill(255) };
  const result = createClientId(source);
  assert.equal(result, 'ffffffff-ffff-4fff-bfff-ffffffffffff');
  assert.match(result, uuidV4);
});

test('LAN HTTP fallback uses browser randomness for distinct capture IDs', () => {
  const source = { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto) };
  const ids = Array.from({ length: 100 }, () => createClientId(source));
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, uuidV4);
});
