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

const chineseWords = new Intl.Segmenter('zh', { granularity: 'word' });
const questionWords = new Set([
  '我', '我的', '我们', '你', '请', '请问', '帮', '能', '可以', '告诉', '一下', '总结', '关于',
  '笔记', '记录', '内容', '相关', '里', '中', '有', '的', '了', '是', '在', '吗', '呢', '和',
  '哪些', '哪个', '什么', '什么时候', '何时', '时间', '时候', '多少', '如何', '怎么', '哪里', '为什么'
]);
const genericTerms = new Set(['项目', '计划', '上线', '最近', '收藏', '知识', '知识库']);

// Postgres simple text search and local-hash can both treat a Chinese clause as one token.
export function chineseQuestionTerms(question: string) {
  // Keep the original search for long prompts. A prefix could omit a qualifier.
  if (question.length > 500) return [];
  const query = normalizeSearchText(question);
  if (!/\p{Script=Han}/u.test(query)) return [];
  const terms = new Set<string>();
  for (const { segment, isWordLike } of chineseWords.segment(query)) {
    if (isWordLike && !questionWords.has(segment)) terms.add(segment.toLowerCase());
  }
  if (terms.size > 8) return [];
  const keywords = [...terms];
  const hasTopic = keywords.some(term => term.length >= 2 && /\p{L}/u.test(term) && !genericTerms.has(term));
  return hasTopic ? keywords : [];
}
