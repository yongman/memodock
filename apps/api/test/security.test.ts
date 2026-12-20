import assert from 'node:assert/strict';
import test from 'node:test';
import {
  csrfTokensMatch,
  decryptProviderKey,
  encryptProviderKey,
  isActiveContentType,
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

test('Ollama private hosts require an explicit allowlist', () => {
  assert.throws(
    () => parseProviderUrl('http://192.168.1.20:11434', 'ollama'),
    { code: 'unsafe_provider_url' }
  );
  const allowed = parseProviderUrl('http://192.168.1.20:11434', 'ollama', {
    allowedPrivateHosts: ['192.168.1.20']
  });
  assert.equal(allowed.isAllowedPrivateHost, true);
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
