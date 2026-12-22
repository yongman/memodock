import assert from 'node:assert/strict';
import { promises as dns } from 'node:dns';
import test from 'node:test';
import { config, envSchema } from '../src/config.js';
import { validateProviderBaseUrl } from '../src/providers.js';
import {
  assertProviderUrlSafe,
  csrfTokensMatch,
  decryptProviderKey,
  encryptProviderKey,
  isActiveContentType,
  lookupPublicProvider,
  parseProviderUrl,
  safeAttachmentContentType,
  safeAttachmentFilename
} from '../src/security.js';

const encryptionKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

test('Anthropic requires public HTTPS and none rejects all endpoints', () => {
  for (const value of [
    'http://127.0.0.1:4000', 'https://10.0.0.4/provider', 'https://api:4000',
    'https://localhost:11434', 'http://models.example.org'
  ]) {
    assert.throws(() => parseProviderUrl(value, 'anthropic'), { code: 'unsafe_provider_url' });
  }
  assert.throws(() => parseProviderUrl('https://models.example.org', 'none'), { code: 'unsafe_provider_url' });
});

test('the environment schema ignores obsolete compatible endpoint settings', () => {
  for (const legacy of [{}, { OPENAI_COMPATIBLE_LAN_ENDPOINTS: '' }, { OPENAI_COMPATIBLE_LAN_ENDPOINTS: '10.0.0.1:80' }]) {
    assert.equal('OPENAI_COMPATIBLE_LAN_ENDPOINTS' in envSchema.parse(legacy), false);
  }
});

test('compatible endpoints accept HTTP and HTTPS across hosts and ports', () => {
  for (const provider of ['custom', 'openai-compatible'] as const) {
    for (const url of [
      'http://192.168.31.2:11434', 'https://192.168.31.2:11435/v1', 'http://model.local',
      'https://other.internal:8443/proxy/v1/', 'http://[::1]:11434', 'http://models.example.org'
    ]) assert.equal(parseProviderUrl(url, provider).isAllowedPrivateHost, true, url);
  }
});

test('only a standalone star enables arbitrary Ollama hosts', t => {
  const original = config.OLLAMA_ALLOWED_HOSTS;
  t.after(() => { config.OLLAMA_ALLOWED_HOSTS = original; });
  const target = 'http://model.internal:11434';
  for (const value of [undefined, '', ' ', '*.internal', 'nas,*', '*,', ' * ', 'nas,model.internal.example']) {
    config.OLLAMA_ALLOWED_HOSTS = envSchema.parse({ OLLAMA_ALLOWED_HOSTS: value }).OLLAMA_ALLOWED_HOSTS;
    assert.throws(() => parseProviderUrl(target, 'ollama'), { details: { reason: 'ollama_host' } });
    assert.throws(() => parseProviderUrl('https://model.internal', 'ollama'), { details: { reason: 'ollama_host' } });
    assert.equal(parseProviderUrl('https://models.example.org', 'ollama').isAllowedPrivateHost, false);
  }
  config.OLLAMA_ALLOWED_HOSTS = 'nas, MODEL.internal. ';
  assert.equal(parseProviderUrl(target, 'ollama').isAllowedPrivateHost, true);
  assert.throws(() => parseProviderUrl('http://other.internal', 'ollama'), { details: { reason: 'ollama_host' } });

  config.OLLAMA_ALLOWED_HOSTS = envSchema.parse({ OLLAMA_ALLOWED_HOSTS: '*' }).OLLAMA_ALLOWED_HOSTS;
  for (const url of [target, 'https://10.0.0.5', 'http://[::1]:11434', 'http://models.example.org']) {
    assert.equal(parseProviderUrl(url, 'ollama').isAllowedPrivateHost, true);
  }
});

test('compatible and wildcard Ollama URLs still require valid HTTP(S) roots', t => {
  const original = config.OLLAMA_ALLOWED_HOSTS;
  t.after(() => { config.OLLAMA_ALLOWED_HOSTS = original; });
  config.OLLAMA_ALLOWED_HOSTS = '*';
  for (const provider of ['openai-compatible', 'custom', 'ollama'] as const) {
    for (const url of [
      'invalid', 'ftp://model.internal', 'http://', 'http://model.internal:0', 'http://model.internal:65536',
      'http://user:password@model.internal', 'https://model.internal?key=value', 'http://model.internal/#fragment'
    ]) assert.throws(() => parseProviderUrl(url, provider), { details: { reason: 'invalid_url' } }, url);
  }
});

test('built-in endpoints require public DNS at validation and connection time', async t => {
  const original = config.AI_BASE_URL;
  t.after(() => { config.AI_BASE_URL = original; });
  config.AI_BASE_URL = '';
  const answers = [{ address: '1.1.1.1', family: 4 }];
  t.mock.method(dns, 'lookup', async () => answers);
  const openai = await validateProviderBaseUrl('openai-compatible');
  assert.equal(openai.url.origin, 'https://api.openai.com');
  assert.equal(openai.isAllowedPrivateHost, false);
  assert.equal((await validateProviderBaseUrl('anthropic')).url.origin, 'https://api.anthropic.com');
  assert.throws(() => validateProviderBaseUrl('custom'), { details: { reason: 'endpoint_required' } });
  answers.push({ address: '::ffff:192.168.31.2', family: 6 });
  for (const provider of ['openai-compatible', 'anthropic'] as const) {
    await assert.rejects(validateProviderBaseUrl(provider), { code: 'unsafe_provider_url' });
  }
  await assert.rejects(assertProviderUrlSafe('https://provider.example.org', 'anthropic'), { code: 'unsafe_provider_url' });
  await assert.rejects(new Promise((resolve, reject) => {
    lookupPublicProvider('provider.example.org', { all: true }, (error, result) => {
      if (error) reject(error);
      else resolve(result);
    });
  }), { code: 'unsafe_provider_url' });
});

test('provider API keys are encrypted with authenticated encryption and round-trip only with the key', () => {
  const encrypted = encryptProviderKey('provider-secret', encryptionKey);
  assert.match(encrypted, /^v1:/);
  assert.notEqual(encrypted, 'provider-secret');
  assert.equal(decryptProviderKey(encrypted, encryptionKey), 'provider-secret');
  assert.throws(() => decryptProviderKey(encrypted, `${encryptionKey.slice(0, -1)}0`));
});

test('CSRF comparison rejects missing or changed tokens and accepts the exact token', () => {
  assert.equal(csrfTokensMatch(undefined, 'token'), false);
  assert.equal(csrfTokensMatch('token', undefined), false);
  assert.equal(csrfTokensMatch('token', 'other'), false);
  assert.equal(csrfTokensMatch('token', 'token'), true);
});

test('active attachment content is forced to a download-safe MIME type', () => {
  assert.equal(isActiveContentType('image/svg+xml', 'avatar.svg'), true);
  assert.equal(safeAttachmentContentType('image/png', 'avatar.png', Buffer.from('<svg onload="alert(1)">')), 'application/octet-stream');
  assert.equal(safeAttachmentContentType('image/png', 'avatar.png', Buffer.from([0x89, 0x50, 0x4e, 0x47])), 'image/png');
  assert.equal(safeAttachmentFilename(' report/evil\r\n.html '), 'report_evil.html');
});
