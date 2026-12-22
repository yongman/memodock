import assert from 'node:assert/strict';
import test from 'node:test';
import { chineseQuestionTerms, createLocalEmbedding, normalizeSearchText } from '../src/embedding.js';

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

test('Chinese question terms preserve distinct qualifiers and skip broad or truncated queries', () => {
  assert.deepEqual(chineseQuestionTerms('请问 MemoDock 的备份时间是什么时候？'), ['memodock', '备份']);
  assert.deepEqual(chineseQuestionTerms('海棠计划什么时候上线？'), ['海棠', '计划', '上线']);
  assert.deepEqual(chineseQuestionTerms('请总结一下我的笔记'), []);
  assert.deepEqual(chineseQuestionTerms('When will the project launch?'), []);
  assert.deepEqual(chineseQuestionTerms('海棠 A B C D E F G H'), []);
  assert.deepEqual(chineseQuestionTerms('海棠'.repeat(251)), []);
});
