import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalEmbedding, normalizeSearchText } from '../src/embedding.js';

test('local embeddings are deterministic 1536-dimensional vectors', () => {
  const first = createLocalEmbedding('中文 search URL https://example.com');
  const second = createLocalEmbedding('中文 search URL https://example.com');

  assert.equal(first.length, 1536);
  assert.deepEqual(first, second);
  assert.ok(first.some((value) => value !== '0.000000'));
});

test('search text normalization removes control characters and bounds input', () => {
  assert.equal(normalizeSearchText('  中文\u0000  search\nurl  '), '中文 search url');
  assert.equal(normalizeSearchText('a'.repeat(600)).length, 500);
});
