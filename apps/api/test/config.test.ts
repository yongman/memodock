import assert from 'node:assert/strict';
import test from 'node:test';
import { envSchema } from '../src/config.js';

test('no-AI deployment defaults require no external credentials', () => {
  const env = envSchema.parse({});
  assert.equal(env.AI_PROVIDER, 'none');
  assert.equal(env.AI_API_KEY, '');
  assert.equal(env.AI_REQUEST_TIMEOUT_SECONDS, 30);
  assert.equal(env.PROVIDER_ENCRYPTION_KEY, '');
});

test('model deadlines accept only whole seconds from 1 through 600', () => {
  for (const value of ['1', '45', '600']) {
    assert.equal(envSchema.parse({ AI_REQUEST_TIMEOUT_SECONDS: value }).AI_REQUEST_TIMEOUT_SECONDS, Number(value));
  }
  for (const value of ['', ' ', '0', '-1', '0.5', '1.5', '601', '600s', '1e2', 'Infinity']) {
    const parsed = envSchema.safeParse({ AI_REQUEST_TIMEOUT_SECONDS: value });
    assert.equal(parsed.success, false, value);
    assert.deepEqual(parsed.error?.issues[0].path, ['AI_REQUEST_TIMEOUT_SECONDS']);
  }
});

test('invalid provider configuration fails at startup with field errors', () => {
  for (const input of [
    { AI_PROVIDER: 'unknown' },
    { AI_PROVIDER: 'ollama' },
    { AI_PROVIDER: 'anthropic', AI_MODEL: 'test' },
    { AI_PROVIDER: 'openai-compatible', AI_MODEL: 'test', AI_BASE_URL: 'not-a-url' },
    { PROVIDER_ENCRYPTION_KEY: 'too-short' }
  ]) assert.equal(envSchema.safeParse(input).success, false);
});

test('all supported provider environment configurations validate', () => {
  for (const provider of ['openai-compatible', 'anthropic', 'ollama']) {
    assert.equal(envSchema.safeParse({ AI_PROVIDER: provider, AI_MODEL: 'test', AI_API_KEY: 'test-key' }).success, true);
  }
});
