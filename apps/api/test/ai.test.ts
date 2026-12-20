import assert from 'node:assert/strict';
import test from 'node:test';
import { lineDiff } from '../src/ai.js';

test('write-back diff records changed lines for user confirmation', () => {
  assert.deepEqual(lineDiff('one\ntwo', 'one\nchanged\nthree'), [
    { line: 2, before: 'two', after: 'changed' },
    { line: 3, before: '', after: 'three' }
  ]);
});

test('write-back diff returns no changes for the same content', () => {
  assert.deepEqual(lineDiff('same\ncontent', 'same\ncontent'), []);
});
