import assert from 'node:assert/strict';
import test from 'node:test';
import { lineDiff, localAnswer } from '../src/ai.js';

test('write-back diff records changed lines for user confirmation', () => {
  assert.deepEqual(lineDiff('one\ntwo', 'one\nchanged\nthree'), [
    { line: 2, before: 'two', after: 'changed' },
    { line: 3, before: '', after: 'three' }
  ]);
});

test('write-back diff returns no changes for the same content', () => {
  assert.deepEqual(lineDiff('same\ncontent', 'same\ncontent'), []);
});

test('local answers translate the framing and preserve source text', () => {
  const item = { id: '1', title: '收件箱', body: '原文 Inbox', privacyClass: 'standard' as const };
  assert.match(localAnswer('test', [item], 'en'), /Evidence.*[\s\S]+收件箱: 原文 Inbox/);
  assert.match(localAnswer('test', [item], 'zh-CN'), /基于 MemoDock.*[\s\S]+收件箱：原文 Inbox/);
  assert.match(localAnswer('test', [], 'en'), /not enough evidence/);
});
