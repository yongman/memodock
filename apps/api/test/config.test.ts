import assert from 'node:assert/strict';
import test from 'node:test';
import { envSchema } from '../src/config.js';

test('no-AI deployment defaults require no external credentials', () => {
  const env = envSchema.parse({});
  assert.equal(env.AI_PROVIDER, 'none');
  assert.equal(env.AI_API_KEY, '');
  assert.equal(env.PROVIDER_ENCRYPTION_KEY, '');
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
