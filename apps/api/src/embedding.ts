import { createHash } from 'node:crypto';

export const EMBEDDING_DIMENSIONS = 1536;

const tokenPattern = /[\p{L}\p{N}_:/.-]+/gu;

function hashToken(token: string) {
  const digest = createHash('sha256').update(token).digest();
  return {
    bucket: digest.readUInt32BE(0) % EMBEDDING_DIMENSIONS,
    sign: digest[4] % 2 === 0 ? 1 : -1
  };
}

/**
 * A deterministic local embedding makes the vector search path runnable
 * without shipping a provider key. It is intentionally lexical and is
 * replaced by a provider embedding when a provider is configured.
 */
export function createLocalEmbedding(value: string) {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const tokens = value.toLocaleLowerCase().match(tokenPattern) ?? [];

  for (const token of tokens.slice(0, 512)) {
    const { bucket, sign } = hashToken(token);
    vector[bucket] += sign;
  }

  let magnitude = 0;
  for (const value of vector) magnitude += value * value;
  const normalizer = magnitude === 0 ? 1 : Math.sqrt(magnitude);
  return vector.map((value) => (value / normalizer).toFixed(6));
}

export function vectorLiteral(value: string) {
  return `[${createLocalEmbedding(value).join(',')}]`;
}

export function normalizeSearchText(value: string) {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}
