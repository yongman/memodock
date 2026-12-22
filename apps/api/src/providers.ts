import { createHash } from 'node:crypto';
import { Agent } from 'undici';
import { config } from './config.js';
import { pool } from './db.js';
import { AppError } from './errors.js';
import { createLocalEmbedding, EMBEDDING_DIMENSIONS } from './embedding.js';
import { canSendToCloud, defaultPolicy, privacyPolicyQuery, type PrivacyClass, type PrivacyPolicy } from './privacy.js';
import {
  assertProviderUrlSafe,
  decryptProviderKey,
  encryptProviderKey,
  lookupPublicProvider,
  type ProviderName
} from './security.js';

export type { ProviderName };
export type ProviderCapability = 'chat' | 'embedding' | 'reranker' | 'ocr' | 'transcribe';

export type ProviderConfig = {
  provider: ProviderName;
  baseUrl: string | null;
  apiKey: string | null;
  chatModel: string | null;
  embeddingModel: string;
  embeddingVersion: string;
  embeddingDimensions: number;
  rerankerModel: string | null;
  ocrModel: string | null;
  transcribeModel: string | null;
};

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };
export type EmbeddingResult = {
  vector: number[];
  model: string;
  version: string;
  dimensions: number;
  channel: 'local' | 'cloud';
};

export interface UnifiedProvider {
  readonly name: ProviderName;
  readonly capabilities: ProviderCapability[];
  chat(messages: ChatMessage[], model: string): Promise<string | null>;
  embed(input: string, model: string, version: string): Promise<EmbeddingResult>;
  rerank(query: string, documents: string[], model: string): Promise<number[]>;
  ocr(data: Buffer, contentType: string, model: string): Promise<string | null>;
  transcribe(data: Buffer, contentType: string, model: string): Promise<string | null>;
}

function localEmbedding(input: string): EmbeddingResult {
  return {
    vector: createLocalEmbedding(input).map(Number),
    model: 'local-hash',
    version: '1',
    dimensions: EMBEDDING_DIMENSIONS,
    channel: 'local'
  };
}

function serverEndpoint(provider: ProviderName) {
  if (provider === 'none' || provider !== config.AI_PROVIDER) return null;
  return config.AI_BASE_URL || null;
}

export function requiresProviderKey(provider: ProviderName, baseUrl: string | null) {
  return !baseUrl && !serverEndpoint(provider) && (provider === 'openai-compatible' || provider === 'anthropic');
}

export function validateProviderBaseUrl(provider: ProviderName, baseUrl?: string | null) {
  const endpoint = baseUrl ?? serverEndpoint(provider);
  if (endpoint) return assertProviderUrlSafe(endpoint, provider);

  // A legacy null URL could refer to a gateway. Never send that account's
  // credentials to another provider when the configured type differs.
  if (config.AI_BASE_URL || provider === 'custom') {
    throw new AppError('unsafe_provider_url', 'Enter the endpoint URL for this provider', 400, {
      reason: 'endpoint_required'
    });
  }
  // Built-in service roots always require public HTTPS, even for a compatible provider.
  if (provider === 'anthropic') return assertProviderUrlSafe('https://api.anthropic.com', 'public');
  if (provider === 'openai-compatible') return assertProviderUrlSafe('https://api.openai.com', 'public');
  return assertProviderUrlSafe('http://localhost:11434', provider);
}

export function serverProviderSummary() {
  if (config.AI_PROVIDER === 'none') return null;
  const url = config.AI_BASE_URL ? new URL(config.AI_BASE_URL) : null;
  // A reverse proxy path, query or userinfo may contain deployment secrets.
  const showUrl = url && ['http:', 'https:'].includes(url.protocol)
    && !url.username && !url.password && !url.search && !url.hash && /^\/(v1\/?)?$/.test(url.pathname);
  return {
    provider: config.AI_PROVIDER,
    model: config.AI_MODEL,
    baseUrl: showUrl ? url.origin : null
  };
}

// Keep Node's header and body idle timers from cutting short slow model responses.
const requestTimeoutMs = config.AI_REQUEST_TIMEOUT_SECONDS * 1_000;
const timeouts = { headersTimeout: requestTimeoutMs, bodyTimeout: requestTimeoutMs };
const privateDispatcher = new Agent(timeouts);
const publicDispatcher = new Agent({ ...timeouts, connect: { lookup: lookupPublicProvider } });

async function postToProvider(setting: ProviderConfig, path: string, headers: Record<string, string>, payload: object) {
  const { url, isAllowedPrivateHost } = await validateProviderBaseUrl(setting.provider, setting.baseUrl);
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '') + path;
  const options = {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    redirect: 'error' as const,
    dispatcher: isAllowedPrivateHost ? privateDispatcher : publicDispatcher,
    signal: AbortSignal.timeout(requestTimeoutMs)
  };
  return fetch(url.href, options);
}

class NoneProvider implements UnifiedProvider {
  readonly name = 'none' as const;
  readonly capabilities = ['chat', 'embedding', 'reranker', 'ocr', 'transcribe'] as ProviderCapability[];

  async chat() { return null; }
  async embed(input: string) { return localEmbedding(input); }
  async rerank(query: string, documents: string[]) {
    const queryTokens = new Set(query.toLocaleLowerCase().split(/\s+/).filter(Boolean));
    return documents.map((document) => document.toLocaleLowerCase().split(/\s+/).filter((token) => queryTokens.has(token)).length);
  }
  async ocr() { return null; }
  async transcribe() { return null; }
}

class OpenAiCompatibleProvider implements UnifiedProvider {
  readonly capabilities = ['chat', 'embedding', 'reranker', 'ocr', 'transcribe'] as ProviderCapability[];

  constructor(readonly name: 'openai-compatible' | 'ollama' | 'custom', private readonly setting: ProviderConfig) {}

  async chat(messages: ChatMessage[], model: string) {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.setting.apiKey) headers.authorization = `Bearer ${this.setting.apiKey}`;
    const response = await postToProvider(this.setting, '/v1/chat/completions', headers, {
      model, messages, temperature: 0.1, max_tokens: 1_200
    });
    if (!response.ok) throw new AppError('provider_error', `AI provider returned ${response.status}`, 502);
    const payload = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    return payload.choices?.[0]?.message?.content?.trim() || null;
  }

  async embed(input: string, model: string, version: string) {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.setting.apiKey) headers.authorization = `Bearer ${this.setting.apiKey}`;
    const response = await postToProvider(this.setting, '/v1/embeddings', headers, { model, input });
    if (!response.ok) throw new AppError('provider_error', `Embedding provider returned ${response.status}`, 502);
    const payload = await response.json() as { data?: Array<{ embedding?: number[] }> };
    const vector = payload.data?.[0]?.embedding;
    if (!vector?.length) throw new AppError('provider_error', 'Embedding provider returned no vector', 502);
    return { vector, model, version, dimensions: vector.length, channel: 'cloud' as const };
  }

  async rerank(query: string, documents: string[], model: string) {
    const response = await this.chat([
      { role: 'system', content: 'Return a JSON array of relevance scores between 0 and 1 for the supplied documents. Return JSON only.' },
      { role: 'user', content: JSON.stringify({ query, documents }) }
    ], model);
    try {
      const scores = JSON.parse(response ?? '[]');
      return Array.isArray(scores) ? scores.map((score) => Number(score) || 0) : [];
    } catch {
      return [];
    }
  }

  async ocr(data: Buffer, contentType: string, model: string) {
    return this.chat([
      { role: 'system', content: 'Extract the visible text from this document. Return only the extracted text.' },
      { role: 'user', content: `content-type: ${contentType}\ndata-base64: ${data.toString('base64')}` }
    ], model);
  }

  async transcribe(data: Buffer, contentType: string, model: string) {
    return this.chat([
      { role: 'system', content: 'Transcribe the supplied media. Return only the transcript.' },
      { role: 'user', content: `content-type: ${contentType}\ndata-base64: ${data.toString('base64')}` }
    ], model);
  }
}

class AnthropicProvider implements UnifiedProvider {
  readonly name = 'anthropic' as const;
  readonly capabilities = ['chat', 'embedding', 'reranker', 'ocr', 'transcribe'] as ProviderCapability[];

  constructor(private readonly setting: ProviderConfig) {}

  async chat(messages: ChatMessage[], model: string) {
    const system = messages.find((message) => message.role === 'system')?.content;
    const conversation = messages.filter((message) => message.role !== 'system');
    const response = await postToProvider(this.setting, '/v1/messages', {
      'content-type': 'application/json',
      'x-api-key': this.setting.apiKey ?? '',
      'anthropic-version': '2023-06-01'
    }, { model, max_tokens: 1_200, system, messages: conversation });
    if (!response.ok) throw new AppError('provider_error', `AI provider returned ${response.status}`, 502);
    const payload = await response.json() as { content?: Array<{ text?: string }> };
    return payload.content?.map((part) => part.text ?? '').join('').trim() || null;
  }

  async embed(input: string, model: string, version: string) {
    return localEmbedding(`${model}:${version}:${input}`);
  }
  async rerank(query: string, documents: string[], model: string) {
    const result = await this.chat([
      { role: 'system', content: 'Return a JSON array of relevance scores between 0 and 1. Return JSON only.' },
      { role: 'user', content: JSON.stringify({ query, documents }) }
    ], model);
    try {
      const scores = JSON.parse(result ?? '[]');
      return Array.isArray(scores) ? scores.map((score) => Number(score) || 0) : [];
    } catch {
      return [];
    }
  }
  async ocr(data: Buffer, contentType: string, model: string) {
    return this.chat([{ role: 'user', content: `Extract text from ${contentType}: ${data.toString('base64')}` }], model);
  }
  async transcribe(data: Buffer, contentType: string, model: string) {
    return this.chat([{ role: 'user', content: `Transcribe ${contentType}: ${data.toString('base64')}` }], model);
  }
}

type ProviderRow = {
  id: string;
  provider: ProviderName;
  baseUrl: string | null;
  model: string | null;
  encryptedApiKey: string | null;
  embeddingModel: string | null;
  embeddingVersion: string;
  embeddingDimensions: number;
  rerankerModel: string | null;
  ocrModel: string | null;
  transcribeModel: string | null;
};

// Both scalar subqueries use one statement snapshot, even if either row is absent.
export async function getProviderSnapshot(ownerId: string) {
  const result = await pool.query<{ provider: ProviderRow | null; policy: PrivacyPolicy | null }>(
    `SELECT (SELECT row_to_json(saved) FROM (
       SELECT id, provider, base_url AS "baseUrl", model, encrypted_api_key AS "encryptedApiKey",
              embedding_model AS "embeddingModel", embedding_version AS "embeddingVersion",
              embedding_dimensions AS "embeddingDimensions", reranker_model AS "rerankerModel",
              ocr_model AS "ocrModel", transcribe_model AS "transcribeModel"
       FROM provider_settings WHERE owner_id = $1
       ORDER BY is_default DESC, updated_at DESC LIMIT 1
     ) saved) AS provider,
     (SELECT row_to_json(policy) FROM (${privacyPolicyQuery}) policy) AS policy`,
    [ownerId]
  );
  const { provider, policy } = result.rows[0];
  return { provider, policy: policy ?? defaultPolicy };
}

export async function getProviderConfig(ownerId: string): Promise<ProviderConfig> {
  const { provider } = await getProviderSnapshot(ownerId);
  return resolveProviderConfig(provider);
}

export async function resolveProviderConfig(row: ProviderRow | null): Promise<ProviderConfig> {
  let apiKey = row ? row.encryptedApiKey : config.AI_API_KEY || null;
  if (row?.encryptedApiKey) {
    if (row.encryptedApiKey.startsWith('v1:')) {
      apiKey = decryptProviderKey(row.encryptedApiKey);
    } else {
      const migrated = encryptProviderKey(row.encryptedApiKey);
      await pool.query(
        'UPDATE provider_settings SET encrypted_api_key = $1 WHERE id = $2 AND encrypted_api_key = $3',
        [migrated, row.id, row.encryptedApiKey]
      );
    }
  }
  const provider = row?.provider ?? config.AI_PROVIDER;
  return {
    provider,
    baseUrl: row?.baseUrl ?? serverEndpoint(provider),
    apiKey,
    chatModel: row ? row.model : config.AI_MODEL || null,
    embeddingModel: row?.embeddingModel ?? 'local-hash',
    embeddingVersion: row?.embeddingVersion ?? '1',
    embeddingDimensions: row?.embeddingDimensions ?? EMBEDDING_DIMENSIONS,
    rerankerModel: row?.rerankerModel ?? null,
    ocrModel: row?.ocrModel ?? null,
    transcribeModel: row?.transcribeModel ?? null
  };
}

export function createProvider(setting: ProviderConfig): UnifiedProvider {
  if (setting.provider === 'anthropic') return new AnthropicProvider(setting);
  if (setting.provider === 'openai-compatible' || setting.provider === 'ollama' || setting.provider === 'custom') {
    return new OpenAiCompatibleProvider(setting.provider, setting);
  }
  return new NoneProvider();
}

export async function createEmbeddingForProvider(
  ownerId: string, input: string, privacyClass: PrivacyClass, policy?: PrivacyPolicy
): Promise<EmbeddingResult> {
  const snapshot = await getProviderSnapshot(ownerId);
  const setting = await resolveProviderConfig(snapshot.provider);
  if (setting.provider === 'none' || !setting.embeddingModel || setting.embeddingModel === 'local-hash') {
    return localEmbedding(input);
  }
  if (!canSendToCloud(snapshot.policy, privacyClass) || (policy && !canSendToCloud(policy, privacyClass))) {
    return localEmbedding(input);
  }
  const provider = createProvider(setting);
  try {
    return await provider.embed(input, setting.embeddingModel, setting.embeddingVersion);
  } catch {
    return localEmbedding(input);
  }
}

export function providerFingerprint(setting: ProviderConfig) {
  return createHash('sha256')
    .update(`${setting.provider}:${setting.chatModel ?? ''}:${setting.embeddingModel}:${setting.embeddingVersion}`)
    .digest('hex')
    .slice(0, 16);
}
