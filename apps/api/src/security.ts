import { promises as dns } from 'node:dns';
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { config } from './config.js';
import { AppError } from './errors.js';

export type ProviderName = 'openai-compatible' | 'anthropic' | 'ollama' | 'none';

type ProviderUrlOptions = {
  allowedPrivateHosts?: string[];
};

const ACTIVE_CONTENT_TYPES = new Set([
  'application/xhtml+xml',
  'text/html',
  'image/svg+xml',
  'image/svg',
  'application/xml',
  'text/xml'
]);

const LOCAL_HOSTNAMES = new Set(['localhost', 'localhost.localdomain', 'ip6-localhost', 'ip6-loopback']);

function ipv4Bytes(value: string) {
  const parts = value.split('.').map(Number);
  return parts.length === 4 && parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)
    ? parts
    : null;
}

function ipv6Bytes(value: string) {
  const normalized = value.toLowerCase().split('%')[0];
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const expand = (parts: string[]) => {
    const result: number[] = [];
    for (const part of parts) {
      if (part.includes('.')) {
        const bytes = ipv4Bytes(part);
        if (!bytes) return null;
        result.push((bytes[0] << 8) | bytes[1], (bytes[2] << 8) | bytes[3]);
      } else if (/^[0-9a-f]{1,4}$/.test(part)) {
        result.push(Number.parseInt(part, 16));
      } else {
        return null;
      }
    }
    return result;
  };
  const leftWords = expand(left);
  const rightWords = expand(right);
  if (!leftWords || !rightWords) return null;
  const missing = 8 - leftWords.length - rightWords.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  return [...leftWords, ...Array.from({ length: missing }, () => 0), ...rightWords];
}

function isPrivateIp(value: string): boolean {
  const version = isIP(value);
  if (version === 4) {
    const bytes = ipv4Bytes(value);
    if (!bytes) return true;
    const [first, second, third] = bytes;
    return first === 0
      || first === 10
      || first === 100 && second >= 64 && second <= 127
      || first === 127
      || first === 169 && second === 254
      || first === 172 && second >= 16 && second <= 31
      || first === 192 && second === 0 && third === 0
      || first === 192 && second === 0 && third === 2
      || first === 192 && second === 168
      || first === 198 && second === 18
      || first === 198 && second === 19
      || first === 198 && second === 51 && third === 100
      || first === 203 && second === 0 && third === 113
      || first >= 224;
  }
  if (version !== 6) return true;
  const words = ipv6Bytes(value);
  if (!words) return true;
  const first = words[0];
  const mappedIpv4 = words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0
    && words[4] === 0 && words[5] === 0xffff
    ? `${words[6] >> 8}.${words[6] & 255}.${words[7] >> 8}.${words[7] & 255}`
    : null;
  return Boolean(mappedIpv4 && isPrivateIp(mappedIpv4))
    || words.every((word) => word === 0)
    || words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0
      && words[4] === 0 && words[5] === 0 && words[6] === 0 && words[7] === 1
    || (first & 0xfe00) === 0xfc00
    || (first & 0xffc0) === 0xfe80
    || (first & 0xff00) === 0xff00
    || words[0] === 0x2001 && words[1] === 0xdb8;
}

function normalizedAllowedHosts(hosts: string[]) {
  return new Set(hosts.map((host) => host.trim().toLowerCase().replace(/\.$/, '')).filter(Boolean));
}

function unsafeProviderUrl(message: string): never {
  throw new AppError('unsafe_provider_url', message, 400);
}

export function parseProviderUrl(value: string, provider: ProviderName, options: ProviderUrlOptions = {}) {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    unsafeProviderUrl('Provider URL must be a valid URL');
  }

  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    unsafeProviderUrl('Provider URL must use HTTP(S) without embedded credentials');
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const allowedPrivateHosts = normalizedAllowedHosts(options.allowedPrivateHosts ?? []);
  const isAllowedPrivateHost = allowedPrivateHosts.has(hostname);
  const hostnameLooksInternal = LOCAL_HOSTNAMES.has(hostname)
    || hostname.endsWith('.localhost')
    || hostname.endsWith('.local')
    || hostname.endsWith('.internal')
    || !hostname.includes('.');
  const literalPrivate = isIP(hostname) > 0 && isPrivateIp(hostname);

  if (provider === 'none') unsafeProviderUrl('The no-AI provider cannot have a network URL');
  if (provider !== 'ollama' && parsed.protocol !== 'https:') {
    unsafeProviderUrl('External provider URLs must use HTTPS');
  }
  if (provider === 'ollama' && parsed.protocol === 'http:' && !isAllowedPrivateHost) {
    unsafeProviderUrl('HTTP Ollama URLs require an explicit OLLAMA_ALLOWED_HOSTS entry');
  }
  if ((hostnameLooksInternal || literalPrivate) && !isAllowedPrivateHost) {
    unsafeProviderUrl('Provider URL resolves to a local or private network address');
  }

  return { url: parsed, hostname, isAllowedPrivateHost };
}

export async function assertProviderUrlSafe(value: string, provider: ProviderName, options: ProviderUrlOptions = {}) {
  const parsed = parseProviderUrl(value, provider, options);
  if (parsed.isAllowedPrivateHost) return parsed;
  if (isIP(parsed.hostname) > 0) return parsed;
  let addresses: Array<{ address: string }>;
  try {
    addresses = await dns.lookup(parsed.hostname, { all: true, verbatim: true });
  } catch {
    unsafeProviderUrl('Provider hostname could not be resolved');
  }
  if (!addresses.length || addresses.some(({ address }) => isPrivateIp(address))) {
    unsafeProviderUrl('Provider hostname resolves to a local or private network address');
  }
  return parsed;
}

export function allowedOllamaHosts() {
  return config.OLLAMA_ALLOWED_HOSTS.split(',').map((host) => host.trim()).filter(Boolean);
}

export function isActiveContentType(contentType: string, fileName = '') {
  const normalizedType = contentType.split(';', 1)[0].trim().toLowerCase();
  const normalizedName = fileName.toLowerCase();
  return ACTIVE_CONTENT_TYPES.has(normalizedType)
    || normalizedName.endsWith('.svg')
    || normalizedName.endsWith('.html')
    || normalizedName.endsWith('.htm')
    || normalizedName.endsWith('.xhtml');
}

export function safeAttachmentContentType(contentType: string, fileName: string, data: Buffer) {
  const prefix = data.subarray(0, 512).toString('utf8').replace(/^\uFEFF/, '').trimStart().toLowerCase();
  const looksActive = isActiveContentType(contentType, fileName)
    || prefix.startsWith('<svg')
    || prefix.startsWith('<!doctype html')
    || prefix.startsWith('<html')
    || prefix.startsWith('<?xml') && prefix.includes('<svg');
  return looksActive ? 'application/octet-stream' : contentType.split(';', 1)[0].trim().toLowerCase() || 'application/octet-stream';
}

export function safeAttachmentFilename(fileName: string) {
  const cleaned = fileName
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/"<>:|?*]/g, '_')
    .trim()
    .slice(0, 180);
  return cleaned || 'download';
}

function encryptionKey(value = config.PROVIDER_ENCRYPTION_KEY) {
  if (!/^[0-9a-f]{64}$/i.test(value)) {
    throw new AppError(
      'provider_encryption_unconfigured',
      'Provider API key encryption is unavailable. Set PROVIDER_ENCRYPTION_KEY before saving or using provider keys.',
      503
    );
  }
  return Buffer.from(value, 'hex');
}

export function encryptProviderKey(value: string, keyValue?: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(keyValue), iv);
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

export function decryptProviderKey(value: string, keyValue?: string) {
  const [version, ivValue, tagValue, ciphertextValue] = value.split(':');
  if (version !== 'v1' || !ivValue || !tagValue || !ciphertextValue) {
    throw new AppError('provider_key_invalid', 'Stored provider key has an unsupported format', 503);
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(keyValue), Buffer.from(ivValue, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagValue, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertextValue, 'base64url')),
      decipher.final()
    ]).toString('utf8');
  } catch {
    throw new AppError('provider_key_invalid', 'Stored provider key could not be decrypted', 503);
  }
}

export function createCsrfToken() {
  return randomBytes(32).toString('base64url');
}

export function csrfTokensMatch(expected: string | undefined, received: string | undefined) {
  if (!expected || !received) return false;
  const expectedHash = createHash('sha256').update(expected).digest();
  const receivedHash = createHash('sha256').update(received).digest();
  return timingSafeEqual(expectedHash, receivedHash);
}
