import assert from 'node:assert/strict';
import { promises as dns } from 'node:dns';
import test from 'node:test';
import { config, envSchema } from '../src/config.js';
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

test('provider URL validation blocks loopback, private and internal service targets', () => {
  for (const value of [
    'http://127.0.0.1:4000',
    'https://10.0.0.4/provider',
    'https://169.254.169.254/latest/meta-data',
    'https://api:4000',
    'https://localhost:11434'
  ]) {
    assert.throws(() => parseProviderUrl(value, 'openai-compatible'), { code: 'unsafe_provider_url' });
  }
  assert.equal(parseProviderUrl('https://api.openai.com', 'openai-compatible').hostname, 'api.openai.com');
});

test('Ollama and compatible LAN approvals are independent', (t) => {
  const original = { ...config };
  t.after(() => { Object.assign(config, original); });
  config.OLLAMA_ALLOWED_HOSTS = '';
  config.OPENAI_COMPATIBLE_LAN_ENDPOINTS = '192.168.1.20:11434';
  assert.throws(
    () => parseProviderUrl('http://192.168.1.20:11434', 'ollama'),
    { code: 'unsafe_provider_url' }
  );
  config.OLLAMA_ALLOWED_HOSTS = '192.168.1.20';
  config.OPENAI_COMPATIBLE_LAN_ENDPOINTS = '';
  const allowed = parseProviderUrl('http://192.168.1.20:11434', 'ollama');
  assert.equal(allowed.isAllowedPrivateHost, true);
  assert.throws(() => parseProviderUrl('http://192.168.1.20:11434', 'custom'), { details: { reason: 'lan_endpoint' } });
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
  for (const url of [
    'invalid', 'ftp://model.internal', 'http://', 'http://model.internal:0', 'http://model.internal:65536',
    'http://user:password@model.internal', 'https://model.internal?key=value', 'http://model.internal/#fragment'
  ]) assert.throws(() => parseProviderUrl(url, 'ollama'), { details: { reason: 'invalid_url' } }, url);
});

test('compatible exceptions require an exact RFC 1918 address and effective port', t => {
  const original = { ...config };
  t.after(() => { Object.assign(config, original); });
  config.OLLAMA_ALLOWED_HOSTS = '*';
  config.OPENAI_COMPATIBLE_LAN_ENDPOINTS = [
    '192.168.31.2:11434', ' 10.1.2.3:80 ', '172.31.0.4:443', '127.0.0.1:80',
    '169.254.169.254:80', '1.1.1.1:80', 'model.local:80', '*'
  ].join(',');
  for (const provider of ['custom', 'openai-compatible'] as const) {
    for (const value of ['http://192.168.31.2:11434', 'https://192.168.31.2:11434/v1', 'http://10.1.2.3', 'https://172.31.0.4']) {
      assert.equal(parseProviderUrl(value, provider).isAllowedPrivateHost, true);
    }
    for (const value of [
      'http://192.168.31.2:11435', 'https://192.168.31.3:11434', 'https://10.1.2.3',
      'http://127.0.0.1', 'http://169.254.169.254', 'http://1.1.1.1', 'http://model.local',
      'http://user:password@192.168.31.2:11434', 'http://192.168.31.2:11434/?token=secret',
      'http://192.168.31.2:11434/#fragment', 'https://[::ffff:192.168.31.2]:11434'
    ]) assert.throws(() => parseProviderUrl(value, provider), { code: 'unsafe_provider_url' }, value);
    assert.equal(parseProviderUrl('https://1.1.1.1', provider).isAllowedPrivateHost, false);
  }
  for (const provider of ['anthropic', 'none'] as const) {
    assert.throws(() => parseProviderUrl('http://192.168.31.2:11434', provider), { code: 'unsafe_provider_url' });
    assert.throws(() => parseProviderUrl('https://192.168.31.2:11434', provider), { code: 'unsafe_provider_url' });
  }
});

test('external DNS must stay public at validation and connection time', async t => {
  const answers = [{ address: '1.1.1.1', family: 4 }];
  t.mock.method(dns, 'lookup', async () => answers);
  const url = 'https://provider.example.org';
  await assertProviderUrlSafe(url, 'custom');
  answers.push({ address: '::ffff:192.168.31.2', family: 6 });
  await assert.rejects(assertProviderUrlSafe(url, 'custom'), { code: 'unsafe_provider_url' });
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
