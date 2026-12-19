import test from 'node:test';
import assert from 'node:assert/strict';
import { AppError } from '../src/errors.js';

test('AppError carries a stable API error contract', () => {
  const error = new AppError('example_code', 'Example message', 422, { field: 'body' });
  assert.equal(error.code, 'example_code');
  assert.equal(error.statusCode, 422);
  assert.deepEqual(error.details, { field: 'body' });
});
