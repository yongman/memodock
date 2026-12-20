import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { answerWithEvidence, createConversation, lineDiff } from './ai.js';
import { config } from './config.js';
import { pool } from './db.js';
import { EMBEDDING_DIMENSIONS, createLocalEmbedding, normalizeSearchText, vectorLiteral } from './embedding.js';
import { AppError } from './errors.js';
import {
  allowedOllamaHosts,
  assertProviderUrlSafe,
  createCsrfToken,
  csrfTokensMatch,
  encryptProviderKey,
  isActiveContentType,
  safeAttachmentContentType,
  safeAttachmentFilename
} from './security.js';
import { createSession, destroySession, hashPassword, requireSessionUser, requireUser, verifyPassword } from './auth.js';
import { getPrivacyPolicy, normalizePrivacyClass, type PrivacyClass } from './privacy.js';
import { createEmbeddingForProvider, getProviderConfig, providerFingerprint } from './providers.js';
import {
  applySiteTemplate,
  contentHash as mediaContentHash,
  splitMediaText,
  templateMatchesDomain,
  type SiteTemplateRules
} from './media.js';

const credentialsSchema = z.object({
  email: z.string().email().transform((value) => value.toLowerCase()),
  password: z.string().min(12).max(128),
  displayName: z.string().trim().min(1).max(80).optional()
});

const itemSchema = z.object({
  title: z.string().trim().max(240).default(''),
  body: z.string().max(1_000_000),
  type: z.enum(['note', 'link', 'clip', 'image', 'file']).default('note'),
  contentFormat: z.enum(['plain', 'markdown', 'code']).default('plain'),
  sourceUrl: z.string().url().max(2_048).optional(),
  privacyClass: z.enum(['standard', 'sensitive', 'local_only']).optional(),
  sourceTitle: z.string().trim().max(500).optional(),
  sourceAuthor: z.string().trim().max(500).optional(),
  sourcePublishedAt: z.string().datetime().optional(),
  sourceMetadata: z.record(z.string(), z.string()).default({}),
  captureMethod: z.string().trim().min(1).max(80).default('web'),
  capture: z.object({
    author: z.string().optional(),
    published_at: z.string().optional(),
    site_name: z.string().optional(),
    selection_text: z.string().optional(),
    selection_context: z.string().optional(),
    snapshot_html: z.string().max(2_000_000).optional(),
    content_type: z.string().optional(),
    capture_method: z.string().optional(),
    canonical_url: z.string().optional(),
    captured_at: z.string().optional(),
    extraction_error: z.string().optional()
  }).passthrough().optional(),
  idempotencyKey: z.string().trim().min(8).max(200).optional()
});

const itemPatchSchema = itemSchema.partial().extend({
  status: z.enum(['inbox', 'archived']).optional(),
  isFavorite: z.boolean().optional()
});

const listQuerySchema = z.object({
  q: z.string().max(500).optional(),
  view: z.enum(['inbox', 'all', 'favorites', 'archived']).default('inbox'),
  type: z.enum(['note', 'link', 'clip', 'image', 'file']).optional(),
  collectionId: z.string().uuid().optional(),
  tagId: z.string().uuid().optional(),
  sourceDomain: z.string().max(255).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(10_000).default(0)
});

const tagSchema = z.object({ name: z.string().trim().min(1).max(80) });
const collectionSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default('')
});
const smartViewQuerySchema = z.object({
  q: z.string().trim().max(500).optional(),
  view: z.enum(['inbox', 'all', 'favorites', 'archived']).optional(),
  in: z.enum(['inbox', 'all', 'favorites', 'archived']).optional(),
  type: z.enum(['note', 'link', 'clip', 'image', 'file']).optional(),
  collectionId: z.string().uuid().optional(),
  tagId: z.string().uuid().optional(),
  sourceDomain: z.string().trim().max(255).optional(),
  after: z.string().optional(),
  before: z.string().optional()
});
const smartViewSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(''),
  query: smartViewQuerySchema.default({})
});

const organizationCommitSchema = z.object({
  suggestionId: z.string().uuid(),
  fields: z.array(z.enum(['summary', 'tags', 'topics', 'entities', 'actionItems'])).min(1).max(5)
});

const evaluationQuestionSchema = z.object({
  question: z.string().trim().min(1).max(4_000),
  expectedAnswer: z.string().max(20_000).optional(),
  expectedItemIds: z.array(z.string().uuid()).max(50).default([])
});

const organizationModelVersion = 'local-heuristic-v1';

const siteTemplateRulesSchema = z.object({
  title: z.string().trim().max(200).optional(),
  author: z.string().trim().max(200).optional(),
  publishedAt: z.string().trim().max(200).optional(),
  selection: z.string().trim().max(200).optional(),
  metadata: z.record(z.string(), z.string()).optional().default({})
});

const siteTemplateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  domainPattern: z.string().trim().min(1).max(255),
  rules: siteTemplateRulesSchema.default({ metadata: {} }),
  enabled: z.boolean().default(true)
});

function setSessionCookies(reply: FastifyReply, token: string) {
  const csrfToken = createCsrfToken();
  reply.setCookie(config.SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.NODE_ENV === 'production',
    path: '/',
    maxAge: config.SESSION_TTL_DAYS * 24 * 60 * 60
  });
  reply.setCookie(config.CSRF_COOKIE_NAME, csrfToken, {
    httpOnly: false,
    sameSite: 'lax',
    secure: config.NODE_ENV === 'production',
    path: '/',
    maxAge: config.SESSION_TTL_DAYS * 24 * 60 * 60
  });
  return csrfToken;
}

function normalizedSource(sourceUrl?: string) {
  if (!sourceUrl) return { sourceUrl: null, normalizedUrl: null, sourceDomain: null };
  const parsed = new URL(sourceUrl);
  parsed.hash = '';
  return {
    sourceUrl,
    normalizedUrl: parsed.toString(),
    sourceDomain: parsed.hostname.toLowerCase()
  };
}

function contentHash(title: string, body: string, sourceUrl?: string) {
  return createHash('sha256').update(`${title}\n${body}\n${sourceUrl ?? ''}`).digest('hex');
}

function smartViewInput(query: z.infer<typeof smartViewQuerySchema>, limit = 50, offset = 0): SearchInput {
  return {
    q: query.q,
    view: query.in ?? query.view ?? 'all',
    type: query.type,
    collectionId: query.collectionId,
    tagId: query.tagId,
    sourceDomain: query.sourceDomain,
    from: query.after,
    to: query.before,
    limit,
    offset
  };
}

function textSentences(value: string) {
  return value
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?。！？])\s+/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function organizationKeywords(title: string, body: string) {
  const stopWords = new Set([
    'this', 'that', 'with', 'from', 'have', 'will', 'what', 'when', 'where',
    'the', 'and', 'for', 'are', 'was', 'were', '可以', '以及', '这个', '内容',
    '我们', '一个', '进行', '需要', '如果', '没有', '关于'
  ]);
  const counts = new Map<string, number>();
  const tokens = `${title} ${body}`.toLocaleLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_/-]{1,}/gu) ?? [];
  for (const token of tokens) {
    if (token.length < 2 || stopWords.has(token)) continue;
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 6)
    .map(([token]) => token);
}

function organizationEntities(title: string, body: string) {
  const candidates = `${title} ${body}`.match(/#[\p{L}\p{N}_-]+|[A-Z][A-Za-z0-9_-]{2,}|[\u4e00-\u9fff]{2,8}/gu) ?? [];
  const stopWords = new Set(['这是', '我们', '可以', '内容', '知识库', '今天', '然后', '如果']);
  return [...new Set(candidates.map((value) => value.replace(/^#/, '').trim()))]
    .filter((value) => value.length >= 2 && !stopWords.has(value))
    .slice(0, 8)
    .map((name) => ({ name, entityType: 'concept' }));
}

function organizationActionItems(body: string) {
  return body
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^[-*]\s+/, ''))
    .filter((line) => /^(todo|next|action|下一步|待办|需要|应该|计划)/iu.test(line) || /TODO|待办/iu.test(line))
    .map((line) => line.replace(/^(todo|next|action|下一步|待办)[:：\s-]*/iu, '').trim())
    .filter(Boolean)
    .slice(0, 8);
}

function buildOrganizationPayload(item: { title: string; body: string }) {
  const sentences = textSentences(item.body);
  const keywords = organizationKeywords(item.title, item.body);
  return {
    summary: sentences.slice(0, 3).join(' ').slice(0, 600) || item.body.slice(0, 600),
    tags: keywords.slice(0, 5),
    topics: keywords.slice(0, 4),
    entities: organizationEntities(item.title, item.body),
    actionItems: organizationActionItems(item.body)
  };
}

function bodyFromRequest(request: FastifyRequest) {
  return request.body as Record<string, unknown>;
}

async function itemById(ownerId: string, itemId: string, includeDeleted = false) {
  const result = await pool.query(
    `SELECT i.id, i.title, i.body, i.type, i.content_format AS "contentFormat",
            i.source_url AS "sourceUrl", i.normalized_url AS "normalizedUrl",
            i.source_title AS "sourceTitle", i.source_author AS "sourceAuthor",
            i.source_published_at AS "sourcePublishedAt", i.source_domain AS "sourceDomain",
            i.source_metadata AS "sourceMetadata", i.capture_method AS "captureMethod",
            i.source_snapshot AS "sourceSnapshot", i.source_snapshot_hash AS "sourceSnapshotHash",
            i.source_snapshot_fetched_at AS "sourceSnapshotFetchedAt",
            i.source_snapshot_version AS "sourceSnapshotVersion",
            i.reader_status AS "readerStatus", i.read_progress AS "readProgress",
            i.read_at AS "readAt", i.remind_at AS "remindAt",
            i.reader_settings AS "readerSettings", i.link_status AS "linkStatus",
            i.privacy_class AS "privacyClass",
            i.status, i.is_favorite AS "isFavorite", i.capture_status AS "captureStatus",
            i.index_status AS "indexStatus", i.index_error AS "indexError",
            i.content_hash AS "contentHash", i.ai_summary AS "aiSummary",
            i.topics, i.created_at AS "createdAt",
            i.updated_at AS "updatedAt",
            COALESCE((SELECT json_agg(json_build_object('id', t.id, 'name', t.name) ORDER BY t.name)
                      FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = i.id), '[]') AS tags,
            COALESCE((SELECT json_agg(json_build_object('id', c.id, 'name', c.name) ORDER BY c.name)
                      FROM collection_items ci JOIN collections c ON c.id = ci.collection_id WHERE ci.item_id = i.id), '[]') AS collections
     FROM knowledge_items i
     WHERE i.id = $1 AND i.owner_id = $2 ${includeDeleted ? '' : 'AND i.deleted_at IS NULL'}`,
    [itemId, ownerId]
  );
  return result.rows[0] ?? null;
}

async function requireItem(ownerId: string, itemId: string, includeDeleted = false) {
  const item = await itemById(ownerId, itemId, includeDeleted);
  if (!item) throw new AppError('item_not_found', 'Content was not found', 404);
  return item;
}

type SearchInput = z.infer<typeof listQuerySchema>;

async function findItems(ownerId: string, input: SearchInput) {
  const params: unknown[] = [ownerId];
  const conditions = ['i.owner_id = $1'];
  const query = normalizeSearchText(input.q ?? '');

  if (input.view === 'archived') conditions.push(`i.status = 'archived'`);
  else if (input.view === 'favorites') conditions.push(`i.is_favorite = true AND i.status <> 'archived'`);
  else if (input.view === 'inbox') conditions.push(`i.status = 'inbox'`);
  conditions.push('i.deleted_at IS NULL');

  if (input.type) {
    params.push(input.type);
    conditions.push(`i.type = $${params.length}`);
  }
  if (input.collectionId) {
    params.push(input.collectionId);
    conditions.push(`EXISTS (SELECT 1 FROM collection_items filter_ci WHERE filter_ci.item_id = i.id AND filter_ci.collection_id = $${params.length})`);
  }
  if (input.tagId) {
    params.push(input.tagId);
    conditions.push(`EXISTS (SELECT 1 FROM item_tags filter_it WHERE filter_it.item_id = i.id AND filter_it.tag_id = $${params.length})`);
  }
  if (input.sourceDomain) {
    params.push(input.sourceDomain.toLowerCase());
    conditions.push(`i.source_domain = $${params.length}`);
  }
  if (input.from) {
    params.push(input.from);
    conditions.push(`i.created_at >= $${params.length}::timestamptz`);
  }
  if (input.to) {
    params.push(input.to);
    conditions.push(`i.created_at < ($${params.length}::date + interval '1 day')`);
  }

  let score = '0::float8';
  if (query) {
    params.push(query);
    const queryIndex = params.length;
    params.push(vectorLiteral(query));
    const vectorIndex = params.length;
    conditions.push(`(
      to_tsvector('simple', coalesce(i.title, '') || ' ' || coalesce(i.body, ''))
        @@ websearch_to_tsquery('simple', $${queryIndex})
      OR i.title ILIKE '%' || $${queryIndex} || '%'
      OR i.body ILIKE '%' || $${queryIndex} || '%'
      OR EXISTS (SELECT 1 FROM highlights hq WHERE hq.item_id = i.id AND hq.quote ILIKE '%' || $${queryIndex} || '%')
      OR EXISTS (SELECT 1 FROM attachments aq WHERE aq.item_id = i.id AND aq.extracted_text ILIKE '%' || $${queryIndex} || '%')
      OR (i.embedding IS NOT NULL AND (i.embedding <=> $${vectorIndex}::vector) < 0.85)
    )`);
    score = `(
      ts_rank_cd(
        to_tsvector('simple', coalesce(i.title, '') || ' ' || coalesce(i.body, '')),
        websearch_to_tsquery('simple', $${queryIndex})
      ) * 0.65
      + CASE WHEN i.embedding IS NULL THEN 0 ELSE (1 - (i.embedding <=> $${vectorIndex}::vector)) * 0.35 END
    )`;
  }

  params.push(input.limit, input.offset);
  const limitIndex = params.length - 1;
  const offsetIndex = params.length;
  const result = await pool.query(
    `SELECT i.id, i.title, i.body, i.type, i.content_format AS "contentFormat",
            i.source_url AS "sourceUrl", i.source_domain AS "sourceDomain",
            i.source_title AS "sourceTitle", i.source_author AS "sourceAuthor",
            i.source_published_at AS "sourcePublishedAt",
            i.source_metadata AS "sourceMetadata", i.capture_method AS "captureMethod",
            i.reader_status AS "readerStatus", i.read_progress AS "readProgress",
            i.read_at AS "readAt", i.remind_at AS "remindAt",
            i.reader_settings AS "readerSettings", i.link_status AS "linkStatus",
            i.privacy_class AS "privacyClass",
            i.status, i.is_favorite AS "isFavorite", i.capture_status AS "captureStatus",
            i.index_status AS "indexStatus", i.index_error AS "indexError",
            i.created_at AS "createdAt", i.updated_at AS "updatedAt",
            ${score} AS score,
            COALESCE(NULLIF(substring(i.body from 1 for 360), ''), '没有正文') AS snippet,
            COALESCE((SELECT json_agg(json_build_object('id', t.id, 'name', t.name) ORDER BY t.name)
                      FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = i.id), '[]') AS tags,
            COALESCE((SELECT json_agg(json_build_object('id', c.id, 'name', c.name) ORDER BY c.name)
                      FROM collection_items ci JOIN collections c ON c.id = ci.collection_id WHERE ci.item_id = i.id), '[]') AS collections
     FROM knowledge_items i
     WHERE ${conditions.join(' AND ')}
     ORDER BY ${query ? 'score DESC, ' : ''}i.updated_at DESC
     LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
    params
  );
  return result.rows;
}

async function createSyncEvent(client: import('pg').PoolClient, ownerId: string, entityType: string, entityId: string | null, operation: string, payload: unknown) {
  await client.query(
    `INSERT INTO sync_events (owner_id, client_event_id, entity_type, entity_id, operation, payload, status, processed_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'processed', now())
     ON CONFLICT (owner_id, client_event_id) DO NOTHING`,
    [ownerId, randomUUID(), entityType, entityId, operation, JSON.stringify(payload)]
  );
}

function parseImportedMarkdown(content: string) {
  return content
    .split(/\n(?=# )/g)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const lines = part.split('\n');
      const first = lines.shift() ?? '';
      return { title: first.replace(/^#\s*/, '').trim(), body: lines.join('\n').trim(), type: 'note', contentFormat: 'markdown' };
    });
}

function exportMarkdown(items: Array<{ title: string; body: string; sourceUrl?: string | null; createdAt: string }>) {
  return items.map((item) => [
    `# ${item.title || '未命名笔记'}`,
    '',
    item.sourceUrl ? `来源：${item.sourceUrl}` : '',
    `创建时间：${new Date(item.createdAt).toISOString()}`,
    '',
    item.body
  ].join('\n')).join('\n\n---\n\n');
}

async function embeddingForItem(ownerId: string, title: string, body: string) {
  const result = await createEmbeddingForProvider(ownerId, `${title}\n${body}`);
  if (result.dimensions !== EMBEDDING_DIMENSIONS) {
    return {
      vector: vectorLiteral(`${title}\n${body}`),
      model: 'local-hash',
      version: '1',
      dimensions: EMBEDDING_DIMENSIONS
    };
  }
  return {
    vector: `[${result.vector.join(',')}]`,
    model: result.model,
    version: result.version,
    dimensions: result.dimensions
  };
}

function rawToken() {
  return `md_${randomUUID().replaceAll('-', '')}${randomUUID().replaceAll('-', '')}`;
}

function tokenHash(token: string) {
  return createHash('sha256').update(`${config.API_TOKEN_SECRET}:${token}`).digest('hex');
}

async function siteTemplateForDomain(ownerId: string, domain: string) {
  const result = await pool.query(
    `SELECT id, name, domain_pattern AS "domainPattern", rules, enabled,
            created_at AS "createdAt", updated_at AS "updatedAt"
     FROM site_templates
     WHERE owner_id = $1 AND enabled = true
     ORDER BY length(domain_pattern) DESC, updated_at DESC`,
    [ownerId]
  );
  return result.rows.find((template) => templateMatchesDomain(template.domainPattern, domain)) ?? null;
}

async function insertMediaChunks(
  client: import('pg').PoolClient,
  ownerId: string,
  itemId: string,
  text: string,
  pages: string[] | undefined,
  source: string,
  attachmentId?: string
) {
  const chunks = splitMediaText(text, pages);
  await client.query('DELETE FROM document_chunks WHERE item_id = $1 AND owner_id = $2', [itemId, ownerId]);
  for (const [index, chunk] of chunks.entries()) {
    await client.query(
      `INSERT INTO document_chunks (item_id, owner_id, chunk_index, content, locator)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [
        itemId,
        ownerId,
        index,
        chunk,
        JSON.stringify({
          source,
          ...(pages?.length || chunks.length > 1 ? { page: index + 1 } : {}),
          ...(attachmentId ? { attachmentId } : {})
        })
      ]
    );
  }
  return chunks;
}

export async function registerRoutes(app: FastifyInstance) {
  app.addHook('preHandler', async (request) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return;
    if (!request.url.startsWith('/api/v1/')) return;
    if (request.url.startsWith('/api/v1/auth/register') || request.url.startsWith('/api/v1/auth/login')) return;
    if (request.headers.authorization?.startsWith('Bearer ')) return;
    const received = request.headers['x-csrf-token'];
    const receivedToken = Array.isArray(received) ? received[0] : received;
    if (!csrfTokensMatch(request.cookies[config.CSRF_COOKIE_NAME], receivedToken)) {
      throw new AppError('csrf_invalid', 'A valid CSRF token is required for this request', 403);
    }
  });

  app.get('/healthz', async (_request, reply) => {
    try {
      await pool.query('SELECT 1');
      return { status: 'ok', service: 'memodock-api', database: 'ok' };
    } catch {
      return reply.status(503).send({ status: 'degraded', service: 'memodock-api', database: 'unavailable' });
    }
  });

  app.post('/api/v1/auth/register', async (request, reply) => {
    const input = credentialsSchema.parse(request.body);
    const passwordHash = await hashPassword(input.password);
    try {
      const result = await pool.query<{ id: string; email: string; displayName: string }>(
        `INSERT INTO users (email, password_hash, display_name)
         VALUES ($1, $2, $3)
         RETURNING id, email, display_name AS "displayName"`,
        [input.email, passwordHash, input.displayName ?? input.email.split('@')[0]]
      );
      const user = result.rows[0];
      const token = await createSession(user.id);
      const csrfToken = setSessionCookies(reply, token);
      return reply.status(201).send({ user, csrfToken });
    } catch (error: any) {
      if (error?.code === '23505') throw new AppError('email_taken', 'An account with this email already exists', 409);
      throw error;
    }
  });

  app.post('/api/v1/auth/login', async (request, reply) => {
    const input = credentialsSchema.pick({ email: true, password: true }).parse(request.body);
    const result = await pool.query<{ id: string; email: string; displayName: string; passwordHash: string }>(
      `SELECT id, email, display_name AS "displayName", password_hash AS "passwordHash"
       FROM users WHERE email = $1 AND deleted_at IS NULL`,
      [input.email]
    );
    const user = result.rows[0];
    if (!user || !(await verifyPassword(input.password, user.passwordHash))) {
      throw new AppError('invalid_credentials', 'Email or password is incorrect', 401);
    }
    const token = await createSession(user.id);
    const csrfToken = setSessionCookies(reply, token);
    return { user: { id: user.id, email: user.email, displayName: user.displayName }, csrfToken };
  });

  app.post('/api/v1/auth/logout', async (request, reply) => {
    await destroySession(request.cookies[config.SESSION_COOKIE_NAME]);
    reply.clearCookie(config.SESSION_COOKIE_NAME, { path: '/' });
    reply.clearCookie(config.CSRF_COOKIE_NAME, { path: '/' });
    return reply.status(204).send();
  });

  app.get('/api/v1/auth/me', async (request, reply) => {
    const user = await requireUser(request);
    const csrfToken = request.cookies[config.CSRF_COOKIE_NAME] ?? createCsrfToken();
    if (!request.cookies[config.CSRF_COOKIE_NAME]) {
      reply.setCookie(config.CSRF_COOKIE_NAME, csrfToken, {
        httpOnly: false,
        sameSite: 'lax',
        secure: config.NODE_ENV === 'production',
        path: '/',
        maxAge: config.SESSION_TTL_DAYS * 24 * 60 * 60
      });
    }
    return { user, csrfToken };
  });

  app.get('/api/v1/site-templates', async (request) => {
    const user = await requireUser(request);
    const result = await pool.query(
      `SELECT id, name, domain_pattern AS "domainPattern", rules, enabled,
              created_at AS "createdAt", updated_at AS "updatedAt"
       FROM site_templates WHERE owner_id = $1
       ORDER BY enabled DESC, domain_pattern`,
      [user.id]
    );
    return { templates: result.rows };
  });

  app.post('/api/v1/site-templates', async (request, reply) => {
    const user = await requireUser(request);
    const input = siteTemplateSchema.parse(request.body);
    const result = await pool.query(
      `INSERT INTO site_templates (owner_id, name, domain_pattern, rules, enabled)
       VALUES ($1, $2, $3, $4::jsonb, $5)
       ON CONFLICT (owner_id, domain_pattern) DO UPDATE SET
         name = EXCLUDED.name, rules = EXCLUDED.rules, enabled = EXCLUDED.enabled
       RETURNING id, name, domain_pattern AS "domainPattern", rules, enabled,
                 created_at AS "createdAt", updated_at AS "updatedAt"`,
      [user.id, input.name, input.domainPattern.toLowerCase(), JSON.stringify(input.rules), input.enabled]
    );
    return reply.status(201).send({ template: result.rows[0] });
  });

  app.patch('/api/v1/site-templates/:templateId', async (request) => {
    const user = await requireUser(request);
    const { templateId } = request.params as { templateId: string };
    const input = siteTemplateSchema.partial().parse(request.body);
    const current = await pool.query(
      `SELECT id, name, domain_pattern AS "domainPattern", rules, enabled
       FROM site_templates WHERE id = $1 AND owner_id = $2`,
      [templateId, user.id]
    );
    if (!current.rows[0]) throw new AppError('site_template_not_found', 'Site template was not found', 404);
    const next = { ...current.rows[0], ...input };
    const result = await pool.query(
      `UPDATE site_templates
       SET name = $1, domain_pattern = $2, rules = $3::jsonb, enabled = $4
       WHERE id = $5 AND owner_id = $6
       RETURNING id, name, domain_pattern AS "domainPattern", rules, enabled,
                 created_at AS "createdAt", updated_at AS "updatedAt"`,
      [next.name, next.domainPattern.toLowerCase(), JSON.stringify(next.rules), next.enabled, templateId, user.id]
    );
    return { template: result.rows[0] };
  });

  app.delete('/api/v1/site-templates/:templateId', async (request, reply) => {
    const user = await requireUser(request);
    const { templateId } = request.params as { templateId: string };
    await pool.query('DELETE FROM site_templates WHERE id = $1 AND owner_id = $2', [templateId, user.id]);
    return reply.status(204).send();
  });

  app.post('/api/v1/site-templates/:templateId/reset', async (request, reply) => {
    const user = await requireUser(request);
    const { templateId } = request.params as { templateId: string };
    await pool.query('DELETE FROM site_templates WHERE id = $1 AND owner_id = $2', [templateId, user.id]);
    return reply.status(204).send();
  });

  app.post('/api/v1/site-templates/preview', async (request) => {
    const user = await requireUser(request);
    const input = z.object({
      domain: z.string().trim().min(1).max(255),
      html: z.string().max(2_000_000),
      selection: z.string().max(50_000).default(''),
      metadata: z.record(z.string(), z.string()).default({}),
      rules: siteTemplateRulesSchema.optional()
    }).parse(request.body);
    const template = input.rules
      ? { rules: input.rules, name: 'preview', domainPattern: input.domain }
      : await siteTemplateForDomain(user.id, input.domain);
    const rules = (template?.rules ?? {}) as SiteTemplateRules;
    return {
      template: template ? {
        id: (template as { id?: string }).id ?? null,
        name: template.name,
        domainPattern: template.domainPattern
      } : null,
      extracted: applySiteTemplate(rules, input)
    };
  });

  app.get('/api/v1/items', async (request) => {
    const user = await requireUser(request, 'items:read');
    const input = listQuerySchema.parse(request.query);
    return { items: await findItems(user.id, input) };
  });

  app.get('/api/v1/search', async (request) => {
    const user = await requireUser(request, 'search:read');
    const input = listQuerySchema.extend({ q: z.string().min(1).max(500) }).parse(request.query);
    return {
      query: normalizeSearchText(input.q),
      scope: { view: input.view, type: input.type ?? null, collectionId: input.collectionId ?? null, tagId: input.tagId ?? null },
      items: await findItems(user.id, input)
    };
  });

  app.get('/api/v1/smart-views', async (request) => {
    const user = await requireUser(request);
    const result = await pool.query(
      `SELECT id, name, description, query, created_at AS "createdAt", updated_at AS "updatedAt"
       FROM smart_views WHERE owner_id = $1 ORDER BY name`,
      [user.id]
    );
    return { views: result.rows };
  });

  app.post('/api/v1/smart-views', async (request, reply) => {
    const user = await requireUser(request);
    const input = smartViewSchema.parse(request.body);
    const result = await pool.query(
      `INSERT INTO smart_views (owner_id, name, description, query)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (owner_id, name) DO UPDATE SET description = EXCLUDED.description, query = EXCLUDED.query
       RETURNING id, name, description, query, created_at AS "createdAt", updated_at AS "updatedAt"`,
      [user.id, input.name, input.description, JSON.stringify(input.query)]
    );
    return reply.status(201).send({ view: result.rows[0] });
  });

  app.patch('/api/v1/smart-views/:viewId', async (request) => {
    const user = await requireUser(request);
    const { viewId } = request.params as { viewId: string };
    const input = smartViewSchema.partial().parse(request.body);
    const existing = await pool.query(
      `SELECT id, name, description, query FROM smart_views WHERE id = $1 AND owner_id = $2`,
      [viewId, user.id]
    );
    if (!existing.rows[0]) throw new AppError('smart_view_not_found', 'Smart view was not found', 404);
    const current = existing.rows[0];
    const result = await pool.query(
      `UPDATE smart_views
       SET name = $1, description = $2, query = $3::jsonb
       WHERE id = $4 AND owner_id = $5
       RETURNING id, name, description, query, created_at AS "createdAt", updated_at AS "updatedAt"`,
      [
        input.name ?? current.name,
        input.description ?? current.description,
        JSON.stringify(input.query ?? current.query),
        viewId,
        user.id
      ]
    );
    return { view: result.rows[0] };
  });

  app.delete('/api/v1/smart-views/:viewId', async (request, reply) => {
    const user = await requireUser(request);
    const { viewId } = request.params as { viewId: string };
    await pool.query('DELETE FROM smart_views WHERE id = $1 AND owner_id = $2', [viewId, user.id]);
    return reply.status(204).send();
  });

  app.get('/api/v1/smart-views/:viewId/items', async (request) => {
    const user = await requireUser(request);
    const { viewId } = request.params as { viewId: string };
    const paging = z.object({
      limit: z.coerce.number().int().min(1).max(100).default(50),
      offset: z.coerce.number().int().min(0).max(10_000).default(0)
    }).parse(request.query);
    const result = await pool.query<{ query: z.infer<typeof smartViewQuerySchema> }>(
      `SELECT query FROM smart_views WHERE id = $1 AND owner_id = $2`,
      [viewId, user.id]
    );
    if (!result.rows[0]) throw new AppError('smart_view_not_found', 'Smart view was not found', 404);
    const query = smartViewQuerySchema.parse(result.rows[0].query);
    return { items: await findItems(user.id, smartViewInput(query, paging.limit, paging.offset)), query };
  });

  app.get('/api/v1/items/:itemId', async (request) => {
    const user = await requireUser(request, 'items:read');
    const { itemId } = request.params as { itemId: string };
    const item = await requireItem(user.id, itemId);
    const [revisions, attachments, highlights, actions, entities] = await Promise.all([
      pool.query(
        `SELECT id, revision_number AS "revisionNumber", title, body, created_at AS "createdAt"
         FROM item_revisions WHERE item_id = $1 AND owner_id = $2 ORDER BY revision_number DESC`,
        [itemId, user.id]
      ),
      pool.query(
        `SELECT id, file_name AS "fileName", content_type AS "contentType", byte_size AS "byteSize",
                extracted_text AS "extractedText", created_at AS "createdAt"
         FROM attachments WHERE item_id = $1 AND owner_id = $2 ORDER BY created_at DESC`,
        [itemId, user.id]
      ),
      pool.query(
        `SELECT id, quote, locator, created_at AS "createdAt"
         FROM highlights WHERE item_id = $1 AND owner_id = $2 ORDER BY created_at DESC`,
        [itemId, user.id]
      ),
      pool.query(
        `SELECT id, text, status, created_at AS "createdAt", completed_at AS "completedAt"
         FROM item_action_items WHERE item_id = $1 AND owner_id = $2 ORDER BY created_at DESC`,
        [itemId, user.id]
      ),
      pool.query(
        `SELECT e.id, e.name, e.entity_type AS "entityType", ie.source
         FROM item_entities ie JOIN entities e ON e.id = ie.entity_id
         WHERE ie.item_id = $1 AND e.owner_id = $2 ORDER BY e.name`,
        [itemId, user.id]
      )
    ]);
    return {
      item,
      revisions: revisions.rows,
      attachments: attachments.rows,
      highlights: highlights.rows,
      actionItems: actions.rows,
      entities: entities.rows
    };
  });

  app.get('/api/v1/items/:itemId/related', async (request) => {
    const user = await requireUser(request);
    const { itemId } = request.params as { itemId: string };
    await requireItem(user.id, itemId);
    const source = await pool.query<{ embedding: string | null; contentHash: string | null; normalizedUrl: string | null }>(
      `SELECT embedding, content_hash AS "contentHash", normalized_url AS "normalizedUrl"
       FROM knowledge_items WHERE id = $1 AND owner_id = $2`,
      [itemId, user.id]
    );
    const current = source.rows[0];
    const [similar, related, duplicates, backlinks, outgoing] = await Promise.all([
      current?.embedding
        ? pool.query(
          `SELECT i.id, i.title, i.body, i.type, i.source_url AS "sourceUrl",
                  round((1 - (i.embedding <=> $3::vector))::numeric, 4)::float8 AS score,
                  'similar' AS "relationType"
           FROM knowledge_items i
           WHERE i.owner_id = $1 AND i.id <> $2 AND i.deleted_at IS NULL AND i.embedding IS NOT NULL
           ORDER BY i.embedding <=> $3::vector
           LIMIT 8`,
          [user.id, itemId, current.embedding]
        )
        : Promise.resolve({ rows: [] }),
      pool.query(
        `WITH candidate_scores AS (
           SELECT i.id,
                  (
                    CASE WHEN i.source_domain IS NOT NULL AND i.source_domain = current_item.source_domain THEN 2 ELSE 0 END
                    + (SELECT count(*) FROM item_tags a JOIN item_tags b ON b.tag_id = a.tag_id
                       WHERE a.item_id = $2 AND b.item_id = i.id)
                    + (SELECT count(*) FROM collection_items a JOIN collection_items b ON b.collection_id = a.collection_id
                       WHERE a.item_id = $2 AND b.item_id = i.id)
                  )::float8 AS score
           FROM knowledge_items i
           JOIN knowledge_items current_item ON current_item.id = $2
           WHERE i.owner_id = $1 AND i.id <> $2 AND i.deleted_at IS NULL
         )
         SELECT i.id, i.title, i.body, i.type, i.source_url AS "sourceUrl",
                candidate_scores.score, 'related' AS "relationType"
         FROM candidate_scores JOIN knowledge_items i ON i.id = candidate_scores.id
         WHERE candidate_scores.score > 0
         ORDER BY candidate_scores.score DESC, i.updated_at DESC
         LIMIT 8`,
        [user.id, itemId]
      ),
      pool.query(
        `SELECT i.id, i.title, i.body, i.type, i.source_url AS "sourceUrl",
                1::float8 AS score, 'duplicate' AS "relationType"
         FROM knowledge_items i
         WHERE i.owner_id = $1 AND i.id <> $2 AND i.deleted_at IS NULL
           AND (($3::text IS NOT NULL AND i.content_hash = $3::text)
             OR ($4::text IS NOT NULL AND i.normalized_url = $4::text))
         ORDER BY i.updated_at DESC LIMIT 8`,
        [user.id, itemId, current?.contentHash ?? null, current?.normalizedUrl ?? null]
      ),
      pool.query(
        `SELECT i.id, i.title, i.body, i.type, i.source_url AS "sourceUrl",
                r.relation_type AS "relationType", 1::float8 AS score
         FROM relations r JOIN knowledge_items i ON i.id = r.from_item_id
         WHERE r.owner_id = $1 AND r.to_item_id = $2 AND i.deleted_at IS NULL
         ORDER BY i.updated_at DESC LIMIT 20`,
        [user.id, itemId]
      ),
      pool.query(
        `SELECT i.id, i.title, i.body, i.type, i.source_url AS "sourceUrl",
                r.relation_type AS "relationType", 1::float8 AS score
         FROM relations r JOIN knowledge_items i ON i.id = r.to_item_id
         WHERE r.owner_id = $1 AND r.from_item_id = $2 AND i.deleted_at IS NULL
         ORDER BY i.updated_at DESC LIMIT 20`,
        [user.id, itemId]
      )
    ]);
    return {
      similar: similar.rows,
      related: related.rows,
      duplicates: duplicates.rows,
      backlinks: backlinks.rows,
      outgoing: outgoing.rows
    };
  });

  app.post('/api/v1/items/:itemId/relations', async (request) => {
    const user = await requireUser(request);
    const { itemId } = request.params as { itemId: string };
    const input = z.object({
      toItemId: z.string().uuid(),
      relationType: z.enum(['link', 'reference', 'related']).default('link')
    }).parse(request.body);
    await requireItem(user.id, itemId);
    await requireItem(user.id, input.toItemId);
    const result = await pool.query(
      `INSERT INTO relations (owner_id, from_item_id, to_item_id, relation_type)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (from_item_id, to_item_id, relation_type) DO NOTHING
       RETURNING id, from_item_id AS "fromItemId", to_item_id AS "toItemId",
                 relation_type AS "relationType", created_at AS "createdAt"`,
      [user.id, itemId, input.toItemId, input.relationType]
    );
    return { relation: result.rows[0] ?? null };
  });

  app.post('/api/v1/items', async (request, reply) => {
    const user = await requireUser(request, 'items:write');
    const input = itemSchema.parse(request.body);
    const policy = await getPrivacyPolicy(user.id);
    const privacyClass = normalizePrivacyClass(input.privacyClass, policy.defaultPrivacyClass);
    const headerKey = request.headers['idempotency-key'];
    const idempotencyKey = input.idempotencyKey ?? (Array.isArray(headerKey) ? headerKey[0] : headerKey);
    if (idempotencyKey) {
      const existing = await pool.query<{ response: unknown }>(
        `SELECT response FROM idempotency_keys WHERE owner_id = $1 AND key = $2 AND expires_at > now()`,
        [user.id, idempotencyKey]
      );
      if (existing.rows[0]) return reply.status(200).send(existing.rows[0].response);
    }

    const capture = input.capture;
    const captureMethod = input.captureMethod === 'web' ? (capture?.capture_method ?? 'web') : input.captureMethod;
    const sourceMetadata = {
      ...input.sourceMetadata,
      ...(capture?.site_name ? { siteName: capture.site_name } : {}),
      ...(capture?.selection_text ? { selectionText: capture.selection_text } : {}),
      ...(capture?.selection_context ? { selectionContext: capture.selection_context } : {}),
      ...(capture?.content_type ? { contentType: capture.content_type } : {}),
      ...(capture?.extraction_error ? { extractionError: capture.extraction_error } : {})
    };
    const source = normalizedSource(input.sourceUrl);
    const embedding = await embeddingForItem(user.id, input.title, input.body);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const itemResult = await client.query(
        `INSERT INTO knowledge_items
          (owner_id, title, body, type, content_format, source_url, normalized_url, source_domain,
           source_title, source_author, source_published_at, source_metadata, capture_method,
           content_hash, embedding, embedding_model, embedding_version, embedding_dimensions,
           privacy_class, capture_status, index_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13,
                 $14, $15::vector, $16, $17, $18, $19, 'captured', 'indexed')
         RETURNING id, title, body, type, content_format AS "contentFormat",
                   source_url AS "sourceUrl", source_domain AS "sourceDomain",
                   source_title AS "sourceTitle", source_author AS "sourceAuthor",
                   source_published_at AS "sourcePublishedAt",
                   source_metadata AS "sourceMetadata", capture_method AS "captureMethod",
                   reader_status AS "readerStatus", read_progress AS "readProgress",
                   link_status AS "linkStatus", privacy_class AS "privacyClass", status,
                   is_favorite AS "isFavorite", capture_status AS "captureStatus",
                   index_status AS "indexStatus", created_at AS "createdAt", updated_at AS "updatedAt"`,
        [
          user.id, input.title, input.body, input.type, input.contentFormat,
          source.sourceUrl, source.normalizedUrl, source.sourceDomain,
          input.sourceTitle ?? null, input.sourceAuthor ?? capture?.author ?? null, input.sourcePublishedAt ?? null,
          JSON.stringify(sourceMetadata), captureMethod,
          contentHash(input.title, input.body, input.sourceUrl), embedding.vector,
          embedding.model, embedding.version, embedding.dimensions, privacyClass
        ]
      );
      const created = itemResult.rows[0];
      await client.query(
        `INSERT INTO item_revisions (item_id, owner_id, title, body, revision_number)
         VALUES ($1, $2, $3, $4, 1)`,
        [created.id, user.id, input.title, input.body]
      );
      if (capture?.snapshot_html) {
        const snapshotHash = mediaContentHash(capture.snapshot_html);
        await client.query(
          `INSERT INTO item_snapshots
             (item_id, owner_id, version, content, content_hash, source_url, content_type, change_status)
           VALUES ($1, $2, 1, $3, $4, $5, $6, 'initial')`,
          [created.id, user.id, capture.snapshot_html, snapshotHash, input.sourceUrl ?? null, capture.content_type ?? 'text/html']
        );
        await client.query(
          `UPDATE knowledge_items
           SET source_snapshot = $1, source_snapshot_hash = $2,
               source_snapshot_fetched_at = now(), source_snapshot_version = 1
           WHERE id = $3 AND owner_id = $4`,
          [capture.snapshot_html, snapshotHash, created.id, user.id]
        );
      }
      await createSyncEvent(client, user.id, 'item', created.id, 'create', created);
      const response = { item: created };
      if (idempotencyKey) {
        await client.query(
          `INSERT INTO idempotency_keys (owner_id, key, response)
           VALUES ($1, $2, $3::jsonb)
           ON CONFLICT (owner_id, key) DO NOTHING`,
          [user.id, idempotencyKey, JSON.stringify(response)]
        );
      }
      await client.query('COMMIT');
      return reply.status(201).send(response);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });

  app.post('/api/v1/voice/capture', async (request, reply) => {
    const user = await requireUser(request);
    const fields: Record<string, string> = {};
    let audio: { filename: string; mimetype: string; data: Buffer } | undefined;
    for await (const part of (request as FastifyRequest & { parts: () => AsyncIterable<any> }).parts()) {
      if (part.type === 'file') {
        if (part.fieldname !== 'audio') continue;
        audio = { filename: part.filename, mimetype: part.mimetype, data: await part.toBuffer() };
      } else {
        fields[part.fieldname] = String(part.value ?? '');
      }
    }
    const transcript = fields.transcript?.trim() ?? '';
    if (!transcript) throw new AppError('voice_transcript_required', 'A transcript is required for the editable voice draft', 400);
    const idempotencyKey = fields.idempotencyKey || request.headers['idempotency-key'];
    const key = Array.isArray(idempotencyKey) ? idempotencyKey[0] : idempotencyKey;
    if (key) {
      const existing = await pool.query<{ response: unknown }>(
        `SELECT response FROM idempotency_keys WHERE owner_id = $1 AND key = $2 AND expires_at > now()`,
        [user.id, key]
      );
      if (existing.rows[0]) return reply.status(200).send(existing.rows[0].response);
    }
    const title = fields.title?.trim() || `语音记录 · ${new Date().toLocaleString('zh-CN')}`;
    const sourceUrl = fields.sourceUrl?.trim() || undefined;
    const source = normalizedSource(sourceUrl);
    const keepAudio = fields.keepAudio !== 'false';
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const itemResult = await client.query(
        `INSERT INTO knowledge_items
          (owner_id, title, body, type, content_format, source_url, normalized_url, source_domain,
           source_metadata, capture_method, content_hash, embedding, capture_status, index_status)
         VALUES ($1, $2, $3, 'file', 'plain', $4, $5, $6, $7::jsonb, 'voice', $8, $9::vector, 'processed', 'indexed')
         RETURNING id, title, body, type, content_format AS "contentFormat",
                   source_url AS "sourceUrl", source_metadata AS "sourceMetadata",
                   capture_method AS "captureMethod", capture_status AS "captureStatus",
                   index_status AS "indexStatus", reader_status AS "readerStatus",
                   read_progress AS "readProgress", created_at AS "createdAt", updated_at AS "updatedAt"`,
        [
          user.id,
          title,
          transcript,
          source.sourceUrl,
          source.normalizedUrl,
          source.sourceDomain,
          JSON.stringify({
            transcription: {
              provider: fields.provider || 'browser-speech',
              editableDraft: true,
              processedAt: new Date().toISOString()
            }
          }),
          contentHash(title, transcript, sourceUrl),
          `[${createLocalEmbedding(`${title}\n${transcript}`).join(',')}]`
        ]
      );
      const item = itemResult.rows[0];
      await client.query(
        `INSERT INTO item_revisions (item_id, owner_id, title, body, revision_number)
         VALUES ($1, $2, $3, $4, 1)`,
        [item.id, user.id, title, transcript]
      );
      let attachment;
      if (audio && keepAudio) {
        const attachmentResult = await client.query(
          `INSERT INTO attachments (item_id, owner_id, storage_key, file_name, content_type, byte_size, data)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, file_name AS "fileName", content_type AS "contentType",
                     byte_size AS "byteSize", created_at AS "createdAt"`,
          [item.id, user.id, `db:${randomUUID()}`, audio.filename.slice(0, 255), audio.mimetype, audio.data.byteLength, audio.data]
        );
        attachment = attachmentResult.rows[0];
      }
      await createSyncEvent(client, user.id, 'item', item.id, 'voice_capture', {
        captureMethod: 'voice',
        hasAudio: Boolean(attachment)
      });
      const response = { item, attachment: attachment ?? null, transcriptProvider: fields.provider || 'browser-speech' };
      if (key) {
        await client.query(
          `INSERT INTO idempotency_keys (owner_id, key, response)
           VALUES ($1, $2, $3::jsonb)
           ON CONFLICT (owner_id, key) DO NOTHING`,
          [user.id, key, JSON.stringify(response)]
        );
      }
      await client.query('COMMIT');
      return reply.status(201).send(response);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });

  app.patch('/api/v1/items/:itemId', async (request) => {
    const user = await requireUser(request);
    const { itemId } = request.params as { itemId: string };
    const current = await requireItem(user.id, itemId);
    const input = itemPatchSchema.parse(request.body);
    const nextTitle = input.title ?? current.title;
    const nextBody = input.body ?? current.body;
    const nextFormat = input.contentFormat ?? current.contentFormat;
    const nextSourceUrl = input.sourceUrl ?? current.sourceUrl;
    const nextPrivacyClass = normalizePrivacyClass(input.privacyClass, current.privacyClass as PrivacyClass);
    const nextSourceTitle = input.sourceTitle ?? current.sourceTitle;
    const nextSourceAuthor = input.sourceAuthor ?? current.sourceAuthor;
    const nextSourcePublishedAt = input.sourcePublishedAt ?? current.sourcePublishedAt;
    const nextSourceMetadata = input.sourceMetadata ?? current.sourceMetadata ?? {};
    const nextCaptureMethod = input.captureMethod ?? current.captureMethod ?? 'web';
    const source = normalizedSource(nextSourceUrl ?? undefined);
    const changedContent = nextTitle !== current.title || nextBody !== current.body || nextFormat !== current.contentFormat;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const embedding = await embeddingForItem(user.id, nextTitle, nextBody);
      const result = await client.query(
        `UPDATE knowledge_items
         SET title = $1, body = $2, content_format = $3, source_url = $4, normalized_url = $5,
             source_domain = $6, source_title = $7, source_author = $8,
             source_published_at = $9, source_metadata = $10::jsonb, capture_method = $11,
             content_hash = $12, embedding = $13::vector,
             embedding_model = $14, embedding_version = $15, embedding_dimensions = $16,
             privacy_class = $17, status = $18, is_favorite = $19,
             index_status = 'indexed', index_error = NULL
         WHERE id = $20 AND owner_id = $21 AND deleted_at IS NULL
         RETURNING id, title, body, type, content_format AS "contentFormat",
                   source_url AS "sourceUrl", source_domain AS "sourceDomain",
                   source_title AS "sourceTitle", source_author AS "sourceAuthor",
                   source_published_at AS "sourcePublishedAt",
                   source_metadata AS "sourceMetadata", capture_method AS "captureMethod",
                   reader_status AS "readerStatus", read_progress AS "readProgress",
                   link_status AS "linkStatus", privacy_class AS "privacyClass", status,
                   is_favorite AS "isFavorite", capture_status AS "captureStatus",
                   index_status AS "indexStatus", created_at AS "createdAt", updated_at AS "updatedAt"`,
        [
          nextTitle, nextBody, nextFormat, source.sourceUrl, source.normalizedUrl, source.sourceDomain,
          nextSourceTitle, nextSourceAuthor, nextSourcePublishedAt, JSON.stringify(nextSourceMetadata),
          nextCaptureMethod, contentHash(nextTitle, nextBody, nextSourceUrl ?? undefined),
          embedding.vector, embedding.model, embedding.version, embedding.dimensions,
          nextPrivacyClass, input.status ?? current.status, input.isFavorite ?? current.isFavorite,
          itemId, user.id
        ]
      );
      if (!result.rows[0]) throw new AppError('item_not_found', 'Content was not found', 404);
      if (changedContent) {
        const latest = await client.query<{ revisionNumber: number }>(
          `SELECT COALESCE(MAX(revision_number), 0) + 1 AS "revisionNumber"
           FROM item_revisions WHERE item_id = $1 AND owner_id = $2`,
          [itemId, user.id]
        );
        await client.query(
          `INSERT INTO item_revisions (item_id, owner_id, title, body, revision_number)
           VALUES ($1, $2, $3, $4, $5)`,
          [itemId, user.id, nextTitle, nextBody, latest.rows[0].revisionNumber]
        );
      }
      await createSyncEvent(client, user.id, 'item', itemId, 'update', result.rows[0]);
      await client.query('COMMIT');
      return { item: result.rows[0] };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });

  app.post('/api/v1/items/:itemId/favorite', async (request) => {
    const user = await requireUser(request);
    const { itemId } = request.params as { itemId: string };
    const body = z.object({ value: z.boolean().optional() }).parse(request.body ?? {});
    const item = await requireItem(user.id, itemId);
    const value = body.value ?? !item.isFavorite;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE knowledge_items SET is_favorite = $1 WHERE id = $2 AND owner_id = $3', [value, itemId, user.id]);
      await createSyncEvent(client, user.id, 'item', itemId, 'update', { id: itemId, isFavorite: value });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return { item: await requireItem(user.id, itemId) };
  });

  app.post('/api/v1/items/:itemId/archive', async (request) => {
    const user = await requireUser(request);
    const { itemId } = request.params as { itemId: string };
    const item = await requireItem(user.id, itemId);
    const body = z.object({ archived: z.boolean().optional() }).parse(request.body ?? {});
    const status = body.archived === undefined ? (item.status === 'archived' ? 'inbox' : 'archived') : (body.archived ? 'archived' : 'inbox');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE knowledge_items SET status = $1 WHERE id = $2 AND owner_id = $3', [status, itemId, user.id]);
      await createSyncEvent(client, user.id, 'item', itemId, 'update', { id: itemId, status });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return { item: await requireItem(user.id, itemId) };
  });

  app.delete('/api/v1/items/:itemId', async (request, reply) => {
    const user = await requireUser(request);
    const { itemId } = request.params as { itemId: string };
    await requireItem(user.id, itemId);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE knowledge_items SET status = 'deleted', deleted_at = now(), index_status = 'removed'
         WHERE id = $1 AND owner_id = $2`,
        [itemId, user.id]
      );
      await client.query('DELETE FROM document_chunks WHERE item_id = $1 AND owner_id = $2', [itemId, user.id]);
      await client.query('DELETE FROM attachments WHERE item_id = $1 AND owner_id = $2', [itemId, user.id]);
      await client.query('DELETE FROM item_tags WHERE item_id = $1', [itemId]);
      await client.query('DELETE FROM collection_items WHERE item_id = $1', [itemId]);
      await createSyncEvent(client, user.id, 'item', itemId, 'delete', { id: itemId });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return reply.status(204).send();
  });

  app.get('/api/v1/items/:itemId/revisions', async (request) => {
    const user = await requireUser(request);
    const { itemId } = request.params as { itemId: string };
    await requireItem(user.id, itemId);
    const result = await pool.query(
      `SELECT id, revision_number AS "revisionNumber", title, body, created_at AS "createdAt"
       FROM item_revisions WHERE item_id = $1 AND owner_id = $2 ORDER BY revision_number DESC`,
      [itemId, user.id]
    );
    return { revisions: result.rows };
  });

  app.get('/api/v1/reading-queue', async (request) => {
    const user = await requireUser(request);
    const input = z.object({
      status: z.enum(['all', 'unread', 'reading', 'read', 'snoozed']).default('all'),
      limit: z.coerce.number().int().min(1).max(100).default(50)
    }).parse(request.query);
    const result = await pool.query(
      `SELECT i.id, i.title, i.body, i.type, i.content_format AS "contentFormat",
              i.source_url AS "sourceUrl", i.source_title AS "sourceTitle",
              i.source_author AS "sourceAuthor", i.source_domain AS "sourceDomain",
              i.source_snapshot_version AS "sourceSnapshotVersion",
              i.reader_status AS "readerStatus", i.read_progress AS "readProgress",
              i.read_at AS "readAt", i.remind_at AS "remindAt",
              i.reader_settings AS "readerSettings", i.link_status AS "linkStatus",
              i.last_link_check_at AS "lastLinkCheckAt", i.updated_at AS "updatedAt",
              COALESCE(NULLIF(substring(i.body from 1 for 360), ''), '没有正文') AS snippet
       FROM knowledge_items i
       WHERE i.owner_id = $1 AND i.deleted_at IS NULL AND i.status <> 'archived'
         AND ($2 = 'all' OR i.reader_status = $2)
       ORDER BY CASE WHEN i.remind_at IS NOT NULL AND i.remind_at <= now() THEN 0 ELSE 1 END,
                i.updated_at DESC
       LIMIT $3`,
      [user.id, input.status, input.limit]
    );
    return { items: result.rows };
  });

  app.post('/api/v1/items/:itemId/reader', async (request) => {
    const user = await requireUser(request);
    const { itemId } = request.params as { itemId: string };
    await requireItem(user.id, itemId);
    const input = z.object({
      status: z.enum(['unread', 'reading', 'read', 'snoozed']).optional(),
      progress: z.number().min(0).max(1).optional(),
      remindAt: z.string().datetime().nullable().optional(),
      settings: z.object({
        fontSize: z.number().int().min(12).max(32).optional(),
        dark: z.boolean().optional(),
        lineHeight: z.number().min(1).max(2.5).optional()
      }).passthrough().optional()
    }).parse(request.body);
    const nextStatus = input.status ?? (input.progress === 1 ? 'read' : 'reading');
    const nextProgress = input.progress ?? (nextStatus === 'read' ? 1 : undefined);
    const result = await pool.query(
      `UPDATE knowledge_items
       SET reader_status = $1,
           read_progress = COALESCE($2, read_progress),
           read_at = CASE WHEN $1 = 'read' THEN COALESCE(read_at, now()) ELSE read_at END,
           remind_at = CASE WHEN $3::boolean THEN $4::timestamptz ELSE remind_at END,
           reader_settings = COALESCE($5::jsonb, reader_settings)
       WHERE id = $6 AND owner_id = $7 AND deleted_at IS NULL
       RETURNING id, reader_status AS "readerStatus", read_progress AS "readProgress",
                 read_at AS "readAt", remind_at AS "remindAt",
                 reader_settings AS "readerSettings"`,
      [
        nextStatus,
        nextProgress ?? null,
        input.remindAt !== undefined,
        input.remindAt ?? null,
        input.settings ? JSON.stringify(input.settings) : null,
        itemId,
        user.id
      ]
    );
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await createSyncEvent(client, user.id, 'item', itemId, 'reader_update', result.rows[0]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return { reader: result.rows[0] };
  });

  app.get('/api/v1/items/:itemId/snapshots', async (request) => {
    const user = await requireUser(request);
    const { itemId } = request.params as { itemId: string };
    await requireItem(user.id, itemId);
    const result = await pool.query(
      `SELECT id, version, content_hash AS "contentHash", source_url AS "sourceUrl",
              content_type AS "contentType", captured_at AS "capturedAt",
              change_status AS "changeStatus", length(content)::int AS "contentLength"
       FROM item_snapshots WHERE item_id = $1 AND owner_id = $2
       ORDER BY version DESC`,
      [itemId, user.id]
    );
    return { snapshots: result.rows };
  });

  app.post('/api/v1/items/:itemId/snapshot', async (request, reply) => {
    const user = await requireUser(request);
    const { itemId } = request.params as { itemId: string };
    const item = await requireItem(user.id, itemId);
    const input = z.object({
      content: z.string().max(2_000_000).optional(),
      sourceUrl: z.string().url().max(2_048).optional(),
      contentType: z.string().trim().max(120).default('text/html'),
      linkStatus: z.enum(['active', 'changed', 'missing', 'blocked', 'error']).default('active')
    }).parse(request.body);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const snapshotHash = input.content === undefined ? item.sourceSnapshotHash : mediaContentHash(input.content);
      const hasNewSnapshot = input.content !== undefined && snapshotHash !== item.sourceSnapshotHash;
      const changed = Boolean(hasNewSnapshot && item.sourceSnapshotHash);
      const version = Number(item.sourceSnapshotVersion ?? 0) + (hasNewSnapshot ? 1 : 0);
      if (hasNewSnapshot) {
        await client.query(
          `INSERT INTO item_snapshots
             (item_id, owner_id, version, content, content_hash, source_url, content_type, change_status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            itemId,
            user.id,
            version,
            input.content,
            snapshotHash,
            input.sourceUrl ?? item.sourceUrl,
            input.contentType,
            item.sourceSnapshotVersion ? 'changed' : 'initial'
          ]
        );
      }
      const updated = await client.query(
        `UPDATE knowledge_items
         SET source_snapshot = COALESCE($1, source_snapshot),
             source_snapshot_hash = COALESCE($2, source_snapshot_hash),
             source_snapshot_fetched_at = CASE WHEN $1 IS NULL THEN source_snapshot_fetched_at ELSE now() END,
             source_snapshot_version = $3,
             last_link_check_at = now(),
             link_status = $4
         WHERE id = $5 AND owner_id = $6
         RETURNING id, source_snapshot_version AS "sourceSnapshotVersion",
                   source_snapshot_hash AS "sourceSnapshotHash",
                   source_snapshot_fetched_at AS "sourceSnapshotFetchedAt",
                   link_status AS "linkStatus"`,
        [input.content ?? null, snapshotHash ?? null, version, changed ? 'changed' : input.linkStatus, itemId, user.id]
      );
      await createSyncEvent(client, user.id, 'item', itemId, 'snapshot_update', updated.rows[0]);
      await client.query('COMMIT');
      return reply.status(hasNewSnapshot ? 201 : 200).send({
        snapshot: updated.rows[0],
        changed,
        previousVersion: item.sourceSnapshotVersion ?? 0,
        currentVersion: version
      });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });

  app.post('/api/v1/items/:itemId/media/process', async (request, reply) => {
    const user = await requireUser(request);
    const { itemId } = request.params as { itemId: string };
    const item = await requireItem(user.id, itemId);
    const input = z.object({
      kind: z.enum(['ocr', 'pdf', 'transcription']),
      attachmentId: z.string().uuid().optional(),
      text: z.string().max(2_000_000).default(''),
      pages: z.array(z.string().max(500_000)).max(5000).optional(),
      provider: z.string().trim().max(120).default('manual'),
      idempotencyKey: z.string().trim().min(8).max(200).optional()
    }).parse(request.body);
    const headerKey = request.headers['idempotency-key'];
    const idempotencyKey = input.idempotencyKey ?? (Array.isArray(headerKey) ? headerKey[0] : headerKey);
    if (idempotencyKey) {
      const existing = await pool.query<{ response: unknown }>(
        `SELECT response FROM idempotency_keys WHERE owner_id = $1 AND key = $2 AND expires_at > now()`,
        [user.id, idempotencyKey]
      );
      if (existing.rows[0]) return reply.status(200).send(existing.rows[0].response);
    }
    if (!input.text.trim() && !input.pages?.some((page) => page.trim())) {
      throw new AppError('media_text_required', 'Provide extracted text or PDF pages', 400);
    }
    if (input.attachmentId) {
      const attachment = await pool.query(
        `SELECT id FROM attachments WHERE id = $1 AND item_id = $2 AND owner_id = $3`,
        [input.attachmentId, itemId, user.id]
      );
      if (!attachment.rows[0]) throw new AppError('attachment_not_found', 'Attachment was not found', 404);
    }
    const source = input.kind === 'ocr' ? 'ocr' : input.kind === 'pdf' ? 'pdf' : 'transcription';
    const chunksText = input.text || (input.pages ?? []).join('\n\n');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const jobResult = await client.query(
        `INSERT INTO processing_jobs
           (owner_id, item_id, job_type, status, attempts, started_at, finished_at)
         VALUES ($1, $2, $3, 'completed', 1, now(), now())
         RETURNING id, job_type AS "jobType", status, attempts, finished_at AS "finishedAt"`,
        [user.id, itemId, `media:${input.kind}`]
      );
      const chunks = await insertMediaChunks(client, user.id, itemId, chunksText, input.pages, source, input.attachmentId);
      const transcriptBody = input.kind === 'transcription' ? chunks.join('\n\n') : item.body;
      const updated = await client.query(
        `UPDATE knowledge_items
         SET body = $1,
             capture_status = 'processed',
             index_status = 'indexed',
             index_error = NULL,
             source_metadata = source_metadata || $2::jsonb,
             capture_method = CASE WHEN $3 = 'transcription' THEN 'voice' ELSE capture_method END
         WHERE id = $4 AND owner_id = $5
         RETURNING id, title, body, capture_status AS "captureStatus",
                   index_status AS "indexStatus", source_metadata AS "sourceMetadata",
                   capture_method AS "captureMethod"`,
        [
          transcriptBody,
          JSON.stringify({
            [input.kind]: {
              provider: input.provider,
              processedAt: new Date().toISOString(),
              attachmentId: input.attachmentId ?? null,
              pageCount: chunks.length
            }
          }),
          input.kind,
          itemId,
          user.id
        ]
      );
      if (input.kind === 'transcription' && transcriptBody !== item.body) {
        const revision = await client.query<{ revisionNumber: number }>(
          `SELECT COALESCE(MAX(revision_number), 0) + 1 AS "revisionNumber"
           FROM item_revisions WHERE item_id = $1 AND owner_id = $2`,
          [itemId, user.id]
        );
        await client.query(
          `INSERT INTO item_revisions (item_id, owner_id, title, body, revision_number)
           VALUES ($1, $2, $3, $4, $5)`,
          [itemId, user.id, item.title, transcriptBody, revision.rows[0].revisionNumber]
        );
      }
      await createSyncEvent(client, user.id, 'item', itemId, 'media_processed', {
        kind: input.kind,
        attachmentId: input.attachmentId ?? null,
        chunkCount: chunks.length,
        processingJobId: jobResult.rows[0].id
      });
      const response = {
        item: updated.rows[0],
        chunks: chunks.map((content, index) => ({ index, content, page: index + 1 })),
        job: jobResult.rows[0]
      };
      if (idempotencyKey) {
        await client.query(
          `INSERT INTO idempotency_keys (owner_id, key, response)
           VALUES ($1, $2, $3::jsonb)
           ON CONFLICT (owner_id, key) DO NOTHING`,
          [user.id, idempotencyKey, JSON.stringify(response)]
        );
      }
      await client.query('COMMIT');
      return reply.status(200).send(response);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });

  app.get('/api/v1/processing-jobs', async (request) => {
    const user = await requireUser(request);
    const input = z.object({
      itemId: z.string().uuid().optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50)
    }).parse(request.query);
    const result = await pool.query(
      `SELECT id, item_id AS "itemId", job_type AS "jobType", status, attempts,
              last_error AS "lastError", scheduled_at AS "scheduledAt",
              started_at AS "startedAt", finished_at AS "finishedAt",
              created_at AS "createdAt"
       FROM processing_jobs
       WHERE owner_id = $1 AND ($2::uuid IS NULL OR item_id = $2::uuid)
       ORDER BY created_at DESC LIMIT $3`,
      [user.id, input.itemId ?? null, input.limit]
    );
    return { jobs: result.rows };
  });

  app.get('/api/v1/tags', async (request) => {
    const user = await requireUser(request);
    const result = await pool.query(
      `SELECT t.id, t.name, count(it.item_id)::int AS "itemCount"
       FROM tags t LEFT JOIN item_tags it ON it.tag_id = t.id
       WHERE t.owner_id = $1 GROUP BY t.id ORDER BY t.name`,
      [user.id]
    );
    return { tags: result.rows };
  });

  app.post('/api/v1/tags', async (request, reply) => {
    const user = await requireUser(request);
    const input = tagSchema.parse(request.body);
    const result = await pool.query(
      `INSERT INTO tags (owner_id, name) VALUES ($1, $2)
       ON CONFLICT (owner_id, name) DO UPDATE SET name = EXCLUDED.name
       RETURNING id, name`,
      [user.id, input.name]
    );
    return reply.status(201).send({ tag: result.rows[0] });
  });

  app.delete('/api/v1/tags/:tagId', async (request, reply) => {
    const user = await requireUser(request);
    const { tagId } = request.params as { tagId: string };
    await pool.query('DELETE FROM tags WHERE id = $1 AND owner_id = $2', [tagId, user.id]);
    return reply.status(204).send();
  });

  app.put('/api/v1/items/:itemId/tags', async (request) => {
    const user = await requireUser(request);
    const { itemId } = request.params as { itemId: string };
    await requireItem(user.id, itemId);
    const input = z.object({ tagIds: z.array(z.string().uuid()).max(50) }).parse(request.body);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM item_tags WHERE item_id = $1', [itemId]);
      if (input.tagIds.length > 0) {
        await client.query(
          `INSERT INTO item_tags (item_id, tag_id)
           SELECT $1, id FROM tags WHERE owner_id = $2 AND id = ANY($3::uuid[])`,
          [itemId, user.id, input.tagIds]
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return { item: await requireItem(user.id, itemId) };
  });

  app.get('/api/v1/collections', async (request) => {
    const user = await requireUser(request);
    const result = await pool.query(
      `SELECT c.id, c.name, c.description, count(ci.item_id)::int AS "itemCount"
       FROM collections c LEFT JOIN collection_items ci ON ci.collection_id = c.id
       WHERE c.owner_id = $1 GROUP BY c.id ORDER BY c.name`,
      [user.id]
    );
    return { collections: result.rows };
  });

  app.post('/api/v1/collections', async (request, reply) => {
    const user = await requireUser(request);
    const input = collectionSchema.parse(request.body);
    const result = await pool.query(
      `INSERT INTO collections (owner_id, name, description) VALUES ($1, $2, $3)
       ON CONFLICT (owner_id, name) DO UPDATE SET description = EXCLUDED.description
       RETURNING id, name, description`,
      [user.id, input.name, input.description]
    );
    return reply.status(201).send({ collection: result.rows[0] });
  });

  app.delete('/api/v1/collections/:collectionId', async (request, reply) => {
    const user = await requireUser(request);
    const { collectionId } = request.params as { collectionId: string };
    await pool.query('DELETE FROM collections WHERE id = $1 AND owner_id = $2', [collectionId, user.id]);
    return reply.status(204).send();
  });

  app.put('/api/v1/items/:itemId/collections', async (request) => {
    const user = await requireUser(request);
    const { itemId } = request.params as { itemId: string };
    await requireItem(user.id, itemId);
    const input = z.object({ collectionIds: z.array(z.string().uuid()).max(50) }).parse(request.body);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM collection_items WHERE item_id = $1', [itemId]);
      if (input.collectionIds.length > 0) {
        await client.query(
          `INSERT INTO collection_items (item_id, collection_id)
           SELECT $1, id FROM collections WHERE owner_id = $2 AND id = ANY($3::uuid[])`,
          [itemId, user.id, input.collectionIds]
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return { item: await requireItem(user.id, itemId) };
  });

  app.post('/api/v1/items/:itemId/highlights', async (request, reply) => {
    const user = await requireUser(request);
    const { itemId } = request.params as { itemId: string };
    await requireItem(user.id, itemId);
    const input = z.object({ quote: z.string().min(1).max(20_000), locator: z.record(z.string(), z.unknown()).default({}) }).parse(request.body);
    const result = await pool.query(
      `INSERT INTO highlights (item_id, owner_id, quote, locator) VALUES ($1, $2, $3, $4)
       RETURNING id, quote, locator, created_at AS "createdAt"`,
      [itemId, user.id, input.quote, JSON.stringify(input.locator)]
    );
    return reply.status(201).send({ highlight: result.rows[0] });
  });

  app.post('/api/v1/items/:itemId/attachments', async (request, reply) => {
    const user = await requireUser(request);
    const { itemId } = request.params as { itemId: string };
    await requireItem(user.id, itemId);
    const file = await request.file();
    if (!file) throw new AppError('file_required', 'Choose a file to attach', 400);
    const data = await file.toBuffer();
    if (data.byteLength > 25 * 1024 * 1024) throw new AppError('file_too_large', 'Files must be 25 MB or smaller', 413);
    const fileName = safeAttachmentFilename(file.filename);
    const contentType = safeAttachmentContentType(file.mimetype, fileName, data);
    const result = await pool.query(
      `INSERT INTO attachments (item_id, owner_id, storage_key, file_name, content_type, byte_size, data)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, file_name AS "fileName", content_type AS "contentType", byte_size AS "byteSize",
                 created_at AS "createdAt"`,
      [itemId, user.id, `db:${randomUUID()}`, fileName, contentType, data.byteLength, data]
    );
    await pool.query(`UPDATE knowledge_items SET index_status = 'pending' WHERE id = $1 AND owner_id = $2`, [itemId, user.id]);
    return reply.status(201).send({ attachment: result.rows[0] });
  });

  app.get('/api/v1/attachments/:attachmentId/download', async (request, reply) => {
    const user = await requireUser(request);
    const { attachmentId } = request.params as { attachmentId: string };
    const result = await pool.query<{ data: Buffer; fileName: string; contentType: string }>(
      `SELECT data, file_name AS "fileName", content_type AS "contentType"
       FROM attachments WHERE id = $1 AND owner_id = $2`,
      [attachmentId, user.id]
    );
    const attachment = result.rows[0];
    if (!attachment?.data) throw new AppError('attachment_not_found', 'Attachment was not found', 404);
    const fileName = safeAttachmentFilename(attachment.fileName);
    const activeContent = isActiveContentType(attachment.contentType, fileName);
    const encodedFileName = encodeURIComponent(fileName).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
    return reply
      .header('content-type', activeContent ? 'application/octet-stream' : attachment.contentType)
      .header('x-content-type-options', 'nosniff')
      .header('content-disposition', `attachment; filename="${fileName}"; filename*=UTF-8''${encodedFileName}`)
      .send(attachment.data);
  });

  app.get('/api/v1/ai/conversations', async (request) => {
    const user = await requireUser(request);
    const result = await pool.query(
      `SELECT id, title, created_at AS "createdAt", updated_at AS "updatedAt"
       FROM conversations WHERE owner_id = $1 ORDER BY updated_at DESC LIMIT 50`,
      [user.id]
    );
    return { conversations: result.rows };
  });

  app.get('/api/v1/ai/conversations/:conversationId', async (request) => {
    const user = await requireUser(request);
    const { conversationId } = request.params as { conversationId: string };
    const conversation = await pool.query(
      `SELECT id, title, created_at AS "createdAt", updated_at AS "updatedAt"
       FROM conversations WHERE id = $1 AND owner_id = $2`,
      [conversationId, user.id]
    );
    if (!conversation.rows[0]) throw new AppError('conversation_not_found', 'Conversation was not found', 404);
    const messages = await pool.query(
      `SELECT m.id, m.role, m.content, m.created_at AS "createdAt",
              m.processing_metadata AS "processingMetadata",
              COALESCE((SELECT json_agg(json_build_object(
                'id', c.id, 'itemId', c.item_id, 'title', c.title, 'excerpt', c.excerpt,
                'sourceUrl', c.source_url, 'locator', c.locator
              ) ORDER BY c.created_at) FROM citations c WHERE c.message_id = m.id), '[]') AS citations
       FROM chat_messages m WHERE m.conversation_id = $1 AND m.owner_id = $2
       ORDER BY m.created_at`,
      [conversationId, user.id]
    );
    return { conversation: conversation.rows[0], messages: messages.rows };
  });

  app.post('/api/v1/ai/ask', async (request) => {
    const user = await requireUser(request);
    const input = z.object({
      question: z.string().trim().min(1).max(4_000),
      conversationId: z.string().uuid().optional(),
      view: z.enum(['inbox', 'all', 'favorites', 'archived']).default('all'),
      collectionId: z.string().uuid().optional(),
      tagId: z.string().uuid().optional()
    }).parse(request.body);
    const evidenceRows = await findItems(user.id, {
      q: input.question, view: input.view, collectionId: input.collectionId, tagId: input.tagId,
      limit: 8, offset: 0
    });
    const evidence = evidenceRows.map((item) => ({
      id: item.id as string,
      title: item.title as string,
      body: item.body as string,
      sourceUrl: item.sourceUrl as string | null,
      sourceTitle: item.title as string,
      sourceDomain: item.sourceDomain as string | null,
      score: Number(item.score ?? 0),
      privacyClass: item.privacyClass as PrivacyClass
    }));
    const generated = await answerWithEvidence(user.id, input.question, evidence);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const conversationId = input.conversationId
        ? (await client.query(`SELECT id FROM conversations WHERE id = $1 AND owner_id = $2`, [input.conversationId, user.id])).rows[0]?.id
        : await createConversation(client, user.id, input.question);
      if (!conversationId) throw new AppError('conversation_not_found', 'Conversation was not found', 404);
      const userMessage = await client.query(
        `INSERT INTO chat_messages (conversation_id, owner_id, role, content)
         VALUES ($1, $2, 'user', $3) RETURNING id, role, content, created_at AS "createdAt"`,
        [conversationId, user.id, input.question]
      );
      const assistantMessage = await client.query(
        `INSERT INTO chat_messages (conversation_id, owner_id, role, content, processing_metadata)
         VALUES ($1, $2, 'assistant', $3, $4::jsonb)
         RETURNING id, role, content, processing_metadata AS "processingMetadata", created_at AS "createdAt"`,
        [conversationId, user.id, generated.answer, JSON.stringify(generated.processing)]
      );
      const citations = [];
      const citedEvidence = evidence.filter((item) => generated.evidenceIds.includes(item.id));
      for (const item of citedEvidence) {
        const citation = await client.query(
          `INSERT INTO citations (message_id, owner_id, item_id, title, excerpt, source_url, locator)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, item_id AS "itemId", title, excerpt, source_url AS "sourceUrl", locator`,
          [assistantMessage.rows[0].id, user.id, item.id, item.title || '未命名笔记', item.body.slice(0, 360), item.sourceUrl, JSON.stringify({ position: 0 })]
        );
        citations.push(citation.rows[0]);
      }
      await client.query('UPDATE conversations SET updated_at = now() WHERE id = $1', [conversationId]);
      await client.query('COMMIT');
      return {
        conversationId,
        message: { ...assistantMessage.rows[0], citations },
        question: userMessage.rows[0],
        scope: { view: input.view, collectionId: input.collectionId ?? null, tagId: input.tagId ?? null },
        provider: generated.provider,
        processing: generated.processing,
        evidenceSufficient: citedEvidence.length > 0
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });

  app.post('/api/v1/ai/writeback/preview', async (request) => {
    const user = await requireUser(request);
    const input = z.object({
      itemId: z.string().uuid(),
      proposedTitle: z.string().max(240).optional(),
      proposedBody: z.string().max(1_000_000).optional()
    }).parse(request.body);
    const item = await requireItem(user.id, input.itemId);
    const proposedTitle = input.proposedTitle ?? item.title;
    const proposedBody = input.proposedBody ?? item.body;
    const revision = await pool.query<{ revisionNumber: number }>(
      `SELECT COALESCE(MAX(revision_number), 0) AS "revisionNumber"
       FROM item_revisions WHERE item_id = $1 AND owner_id = $2`,
      [item.id, user.id]
    );
    const result = await pool.query(
      `INSERT INTO ai_writeback_drafts
         (owner_id, item_id, base_revision, proposed_title, proposed_body, diff, model_version)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
       RETURNING id, item_id AS "itemId", base_revision AS "baseRevision",
                 proposed_title AS "proposedTitle", proposed_body AS "proposedBody",
                 diff, model_version AS "modelVersion",
                 created_at AS "createdAt", expires_at AS "expiresAt"`,
      [user.id, item.id, revision.rows[0].revisionNumber, proposedTitle, proposedBody, JSON.stringify(lineDiff(item.body, proposedBody)), organizationModelVersion]
    );
    return { draft: result.rows[0] };
  });

  app.post('/api/v1/ai/writeback/commit', async (request) => {
    const user = await requireUser(request);
    const input = z.object({ draftId: z.string().uuid() }).parse(request.body);
    const draftResult = await pool.query(
      `SELECT id, item_id AS "itemId", base_revision AS "baseRevision",
              proposed_title AS "proposedTitle", proposed_body AS "proposedBody"
       FROM ai_writeback_drafts
       WHERE id = $1 AND owner_id = $2 AND committed_at IS NULL AND expires_at > now()`,
      [input.draftId, user.id]
    );
    const draft = draftResult.rows[0];
    if (!draft) throw new AppError('draft_not_found', 'This write-back preview has expired', 404);
    const item = await requireItem(user.id, draft.itemId);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const currentRevision = await client.query<{ revisionNumber: number }>(
        `SELECT COALESCE(MAX(revision_number), 0) AS "revisionNumber"
         FROM item_revisions WHERE item_id = $1 AND owner_id = $2`,
        [item.id, user.id]
      );
      if (currentRevision.rows[0].revisionNumber !== draft.baseRevision) {
        throw new AppError('draft_conflict', 'The note changed after this preview was generated', 409);
      }
      const embedding = await embeddingForItem(user.id, draft.proposedTitle, draft.proposedBody);
      const nextRevision = draft.baseRevision + 1;
      const updated = await client.query(
        `UPDATE knowledge_items
         SET title = $1, body = $2, content_hash = $3, embedding = $4::vector,
             embedding_model = $5, embedding_version = $6, embedding_dimensions = $7
         WHERE id = $8 AND owner_id = $9
         RETURNING id, title, body, type, content_format AS "contentFormat",
                   source_url AS "sourceUrl", status, is_favorite AS "isFavorite",
                   created_at AS "createdAt", updated_at AS "updatedAt"`,
        [
          draft.proposedTitle, draft.proposedBody,
          contentHash(draft.proposedTitle, draft.proposedBody, item.sourceUrl ?? undefined),
          embedding.vector, embedding.model, embedding.version, embedding.dimensions,
          item.id, user.id
        ]
      );
      await client.query(
        `INSERT INTO item_revisions (item_id, owner_id, title, body, revision_number)
         VALUES ($1, $2, $3, $4, $5)`,
        [item.id, user.id, draft.proposedTitle, draft.proposedBody, nextRevision]
      );
      await client.query(
        `UPDATE ai_writeback_drafts
         SET committed_at = now(), confirmed_by = $1, confirmed_at = now()
         WHERE id = $2`,
        [user.id, input.draftId]
      );
      await createSyncEvent(client, user.id, 'item', item.id, 'ai_writeback', updated.rows[0]);
      await client.query('COMMIT');
      return { item: updated.rows[0], revisionNumber: nextRevision };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });

  app.post('/api/v1/ai/organize/preview', async (request) => {
    const user = await requireUser(request);
    const input = z.object({ itemId: z.string().uuid() }).parse(request.body);
    const item = await requireItem(user.id, input.itemId);
    const revision = await pool.query<{ revisionNumber: number }>(
      `SELECT COALESCE(MAX(revision_number), 0) AS "revisionNumber"
       FROM item_revisions WHERE item_id = $1 AND owner_id = $2`,
      [item.id, user.id]
    );
    const payload = buildOrganizationPayload({ title: item.title, body: item.body });
    const result = await pool.query(
      `INSERT INTO ai_organization_suggestions
         (owner_id, item_id, base_revision, model_version, payload)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       RETURNING id, item_id AS "itemId", base_revision AS "baseRevision",
                 model_version AS "modelVersion", payload, status,
                 created_at AS "createdAt"`,
      [user.id, item.id, revision.rows[0].revisionNumber, organizationModelVersion, JSON.stringify(payload)]
    );
    return { suggestion: result.rows[0] };
  });

  app.get('/api/v1/items/:itemId/organization-suggestions', async (request) => {
    const user = await requireUser(request);
    const { itemId } = request.params as { itemId: string };
    await requireItem(user.id, itemId);
    const result = await pool.query(
      `SELECT id, item_id AS "itemId", base_revision AS "baseRevision",
              model_version AS "modelVersion", payload, status,
              created_at AS "createdAt", reviewed_at AS "reviewedAt"
       FROM ai_organization_suggestions
       WHERE item_id = $1 AND owner_id = $2
       ORDER BY created_at DESC LIMIT 20`,
      [itemId, user.id]
    );
    return { suggestions: result.rows };
  });

  app.post('/api/v1/ai/organize/commit', async (request) => {
    const user = await requireUser(request);
    const input = organizationCommitSchema.parse(request.body);
    const result = await pool.query(
      `SELECT id, item_id AS "itemId", base_revision AS "baseRevision",
              model_version AS "modelVersion", payload
       FROM ai_organization_suggestions
       WHERE id = $1 AND owner_id = $2 AND status = 'pending'`,
      [input.suggestionId, user.id]
    );
    const suggestion = result.rows[0];
    if (!suggestion) throw new AppError('organization_suggestion_not_found', 'This organization suggestion is no longer pending', 404);
    const item = await requireItem(user.id, suggestion.itemId);
    const currentRevision = await pool.query<{ revisionNumber: number }>(
      `SELECT COALESCE(MAX(revision_number), 0) AS "revisionNumber"
       FROM item_revisions WHERE item_id = $1 AND owner_id = $2`,
      [item.id, user.id]
    );
    if (currentRevision.rows[0].revisionNumber !== suggestion.baseRevision) {
      throw new AppError('organization_suggestion_conflict', 'The note changed after this suggestion was generated', 409);
    }
    const [existingTags, existingActions, existingEntities] = await Promise.all([
      pool.query(`SELECT t.name FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = $1 AND t.owner_id = $2`, [item.id, user.id]),
      pool.query(`SELECT text, status FROM item_action_items WHERE item_id = $1 AND owner_id = $2 ORDER BY created_at`, [item.id, user.id]),
      pool.query(
        `SELECT e.name, e.entity_type AS "entityType"
         FROM item_entities ie JOIN entities e ON e.id = ie.entity_id
         WHERE ie.item_id = $1 AND e.owner_id = $2 ORDER BY e.name`,
        [item.id, user.id]
      )
    ]);
    const payload = suggestion.payload as {
      summary?: string;
      tags?: string[];
      topics?: string[];
      entities?: Array<{ name: string; entityType?: string }>;
      actionItems?: string[];
    };
    const previousState = {
      aiSummary: item.aiSummary ?? null,
      topics: item.topics ?? [],
      tags: existingTags.rows.map((row) => row.name),
      actions: existingActions.rows,
      entities: existingEntities.rows
    };
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (input.fields.includes('summary')) {
        await client.query(
          `UPDATE knowledge_items SET ai_summary = $1 WHERE id = $2 AND owner_id = $3`,
          [payload.summary ?? null, item.id, user.id]
        );
      }
      if (input.fields.includes('topics')) {
        await client.query(
          `UPDATE knowledge_items SET topics = $1::jsonb WHERE id = $2 AND owner_id = $3`,
          [JSON.stringify(payload.topics ?? []), item.id, user.id]
        );
      }
      if (input.fields.includes('tags')) {
        for (const name of payload.tags ?? []) {
          const tag = await client.query<{ id: string }>(
            `INSERT INTO tags (owner_id, name) VALUES ($1, $2)
             ON CONFLICT (owner_id, name) DO UPDATE SET name = EXCLUDED.name
             RETURNING id`,
            [user.id, name]
          );
          await client.query(
            `INSERT INTO item_tags (item_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [item.id, tag.rows[0].id]
          );
        }
      }
      if (input.fields.includes('entities')) {
        for (const candidate of payload.entities ?? []) {
          const entity = await client.query<{ id: string }>(
            `INSERT INTO entities (owner_id, name, entity_type)
             VALUES ($1, $2, $3)
             ON CONFLICT (owner_id, name, entity_type) DO UPDATE SET name = EXCLUDED.name
             RETURNING id`,
            [user.id, candidate.name, candidate.entityType ?? 'concept']
          );
          await client.query(
            `INSERT INTO item_entities (item_id, entity_id, source)
             VALUES ($1, $2, 'ai-confirmed') ON CONFLICT DO NOTHING`,
            [item.id, entity.rows[0].id]
          );
        }
      }
      if (input.fields.includes('actionItems')) {
        for (const text of payload.actionItems ?? []) {
          await client.query(
            `INSERT INTO item_action_items (owner_id, item_id, text)
             SELECT $1, $2, $3
             WHERE NOT EXISTS (
               SELECT 1 FROM item_action_items WHERE owner_id = $1 AND item_id = $2 AND text = $3
             )`,
            [user.id, item.id, text]
          );
        }
      }
      await client.query(
        `UPDATE ai_organization_suggestions
         SET status = 'accepted', previous_state = $1::jsonb, reviewed_at = now(), reviewed_by = $2
         WHERE id = $3 AND owner_id = $2`,
        [JSON.stringify(previousState), user.id, suggestion.id]
      );
      await client.query(
        `INSERT INTO organization_audit_events
           (owner_id, item_id, suggestion_id, action, model_version, payload)
         VALUES ($1, $2, $3, 'accepted', $4, $5::jsonb)`,
        [user.id, item.id, suggestion.id, suggestion.modelVersion, JSON.stringify({ fields: input.fields, payload })]
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return {
      suggestionId: suggestion.id,
      item: await requireItem(user.id, item.id),
      fields: input.fields
    };
  });

  app.post('/api/v1/ai/organize/reject', async (request) => {
    const user = await requireUser(request);
    const input = z.object({ suggestionId: z.string().uuid() }).parse(request.body);
    const result = await pool.query(
      `UPDATE ai_organization_suggestions
       SET status = 'rejected', reviewed_at = now(), reviewed_by = $1
       WHERE id = $2 AND owner_id = $1 AND status = 'pending'
       RETURNING item_id AS "itemId", model_version AS "modelVersion"`,
      [user.id, input.suggestionId]
    );
    if (!result.rows[0]) throw new AppError('organization_suggestion_not_found', 'This organization suggestion is no longer pending', 404);
    await pool.query(
      `INSERT INTO organization_audit_events
         (owner_id, item_id, suggestion_id, action, model_version)
       VALUES ($1, $2, $3, 'rejected', $4)`,
      [user.id, result.rows[0].itemId, input.suggestionId, result.rows[0].modelVersion]
    );
    return { status: 'rejected', suggestionId: input.suggestionId };
  });

  app.post('/api/v1/ai/organize/revert', async (request) => {
    const user = await requireUser(request);
    const input = z.object({ suggestionId: z.string().uuid() }).parse(request.body);
    const result = await pool.query(
      `SELECT id, item_id AS "itemId", previous_state AS "previousState", model_version AS "modelVersion"
       FROM ai_organization_suggestions
       WHERE id = $1 AND owner_id = $2 AND status = 'accepted'`,
      [input.suggestionId, user.id]
    );
    const suggestion = result.rows[0];
    if (!suggestion?.previousState) throw new AppError('organization_revert_unavailable', 'This suggestion has no reversible state', 409);
    const previous = suggestion.previousState as {
      aiSummary: string | null;
      topics: unknown[];
      tags: string[];
      actions: Array<{ text: string; status: string }>;
      entities: Array<{ name: string; entityType: string }>;
    };
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE knowledge_items SET ai_summary = $1, topics = $2::jsonb WHERE id = $3 AND owner_id = $4`,
        [previous.aiSummary, JSON.stringify(previous.topics ?? []), suggestion.itemId, user.id]
      );
      await client.query('DELETE FROM item_tags WHERE item_id = $1', [suggestion.itemId]);
      for (const name of previous.tags ?? []) {
        const tag = await client.query<{ id: string }>(
          `SELECT id FROM tags WHERE owner_id = $1 AND name = $2`,
          [user.id, name]
        );
        if (tag.rows[0]) await client.query(`INSERT INTO item_tags (item_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [suggestion.itemId, tag.rows[0].id]);
      }
      await client.query('DELETE FROM item_action_items WHERE item_id = $1 AND owner_id = $2', [suggestion.itemId, user.id]);
      for (const action of previous.actions ?? []) {
        await client.query(
          `INSERT INTO item_action_items (owner_id, item_id, text, status, completed_at)
           VALUES ($1, $2, $3, $4, CASE WHEN $4 = 'done' THEN now() ELSE NULL END)`,
          [user.id, suggestion.itemId, action.text, action.status]
        );
      }
      await client.query('DELETE FROM item_entities WHERE item_id = $1', [suggestion.itemId]);
      for (const entity of previous.entities ?? []) {
        const found = await client.query<{ id: string }>(
          `SELECT id FROM entities WHERE owner_id = $1 AND name = $2 AND entity_type = $3`,
          [user.id, entity.name, entity.entityType]
        );
        if (found.rows[0]) await client.query(`INSERT INTO item_entities (item_id, entity_id, source) VALUES ($1, $2, 'reverted') ON CONFLICT DO NOTHING`, [suggestion.itemId, found.rows[0].id]);
      }
      await client.query(
        `UPDATE ai_organization_suggestions SET status = 'reverted', reviewed_at = now(), reviewed_by = $1 WHERE id = $2`,
        [user.id, suggestion.id]
      );
      await client.query(
        `INSERT INTO organization_audit_events
           (owner_id, item_id, suggestion_id, action, model_version, payload)
         VALUES ($1, $2, $3, 'reverted', $4, $5::jsonb)`,
        [user.id, suggestion.itemId, suggestion.id, suggestion.modelVersion, JSON.stringify({ previous })]
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return { status: 'reverted', suggestionId: suggestion.id };
  });

  app.get('/api/v1/entities', async (request) => {
    const user = await requireUser(request);
    const result = await pool.query(
      `SELECT e.id, e.name, e.entity_type AS "entityType", e.description,
              count(ie.item_id)::int AS "itemCount"
       FROM entities e LEFT JOIN item_entities ie ON ie.entity_id = e.id
       WHERE e.owner_id = $1
       GROUP BY e.id ORDER BY e.name LIMIT 500`,
      [user.id]
    );
    return { entities: result.rows };
  });

  app.post('/api/v1/entities/:entityId/relations', async (request) => {
    const user = await requireUser(request);
    const { entityId } = request.params as { entityId: string };
    const input = z.object({
      toEntityId: z.string().uuid(),
      relationType: z.string().trim().min(1).max(80),
      evidence: z.record(z.string(), z.unknown()).default({})
    }).parse(request.body);
    const entities = await pool.query(
      `SELECT id FROM entities WHERE owner_id = $1 AND id = ANY($2::uuid[])`,
      [user.id, [entityId, input.toEntityId]]
    );
    if (entities.rows.length !== 2) throw new AppError('entity_not_found', 'Both entities must belong to the current account', 404);
    const result = await pool.query(
      `INSERT INTO entity_relations
         (owner_id, from_entity_id, to_entity_id, relation_type, evidence)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       ON CONFLICT (from_entity_id, to_entity_id, relation_type)
       DO UPDATE SET evidence = EXCLUDED.evidence
       RETURNING id, from_entity_id AS "fromEntityId", to_entity_id AS "toEntityId",
                 relation_type AS "relationType", evidence`,
      [user.id, entityId, input.toEntityId, input.relationType, JSON.stringify(input.evidence)]
    );
    return { relation: result.rows[0] };
  });

  app.post('/api/v1/review/queue/build', async (request) => {
    const user = await requireUser(request);
    const input = z.object({
      queueType: z.enum(['highlight', 'favorite', 'review']).default('review'),
      itemIds: z.array(z.string().uuid()).max(500).optional()
    }).parse(request.body ?? {});
    const candidates = await pool.query<{ id: string; source: unknown }>(
      `SELECT i.id,
              jsonb_build_object(
                'hasHighlight', EXISTS (SELECT 1 FROM highlights h WHERE h.item_id = i.id),
                'isFavorite', i.is_favorite,
                'source', CASE WHEN EXISTS (SELECT 1 FROM highlights h WHERE h.item_id = i.id) THEN 'highlight' ELSE 'favorite' END
              ) AS source
       FROM knowledge_items i
       WHERE i.owner_id = $1 AND i.deleted_at IS NULL
         AND ($2::uuid[] IS NULL OR i.id = ANY($2::uuid[]))
         AND (
           ($3 = 'highlight' AND EXISTS (SELECT 1 FROM highlights h WHERE h.item_id = i.id))
           OR ($3 = 'favorite' AND i.is_favorite = true)
           OR ($3 = 'review' AND (i.is_favorite = true OR EXISTS (SELECT 1 FROM highlights h WHERE h.item_id = i.id)))
         )
       ORDER BY i.updated_at DESC LIMIT 500`,
      [user.id, input.itemIds ?? null, input.queueType]
    );
    for (const candidate of candidates.rows) {
      await pool.query(
        `INSERT INTO review_queue_items (owner_id, item_id, queue_type, source)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (owner_id, item_id, queue_type)
         DO UPDATE SET state = 'queued', due_at = now(), source = EXCLUDED.source, completed_at = NULL`,
        [user.id, candidate.id, input.queueType, JSON.stringify(candidate.source)]
      );
    }
    return { queued: candidates.rows.length };
  });

  app.get('/api/v1/review/queue', async (request) => {
    const user = await requireUser(request);
    const input = z.object({
      queueType: z.enum(['highlight', 'favorite', 'review']).optional(),
      limit: z.coerce.number().int().min(1).max(100).default(30)
    }).parse(request.query);
    const result = await pool.query(
      `SELECT q.id, q.item_id AS "itemId", q.queue_type AS "queueType",
              q.state, q.due_at AS "dueAt", q.source,
              i.title, i.body, i.type, i.source_url AS "sourceUrl",
              COALESCE((SELECT json_agg(json_build_object('quote', h.quote, 'locator', h.locator) ORDER BY h.created_at DESC)
                        FROM highlights h WHERE h.item_id = i.id), '[]') AS highlights
       FROM review_queue_items q JOIN knowledge_items i ON i.id = q.item_id
       WHERE q.owner_id = $1 AND i.deleted_at IS NULL AND q.state <> 'completed'
         AND ($2::text IS NULL OR q.queue_type = $2)
       ORDER BY q.due_at, q.created_at LIMIT $3`,
      [user.id, input.queueType ?? null, input.limit]
    );
    return { queue: result.rows };
  });

  app.post('/api/v1/review/queue/:queueId/complete', async (request) => {
    const user = await requireUser(request);
    const { queueId } = request.params as { queueId: string };
    const result = await pool.query(
      `UPDATE review_queue_items
       SET state = 'completed', completed_at = now()
       WHERE id = $1 AND owner_id = $2
       RETURNING id, state, completed_at AS "completedAt"`,
      [queueId, user.id]
    );
    if (!result.rows[0]) throw new AppError('review_queue_item_not_found', 'Review queue item was not found', 404);
    return { queueItem: result.rows[0] };
  });

  app.post('/api/v1/review/queue/:queueId/snooze', async (request) => {
    const user = await requireUser(request);
    const { queueId } = request.params as { queueId: string };
    const input = z.object({ days: z.number().int().min(1).max(365).default(1) }).parse(request.body ?? {});
    const result = await pool.query(
      `UPDATE review_queue_items
       SET state = 'snoozed', due_at = now() + ($1 || ' days')::interval
       WHERE id = $2 AND owner_id = $3
       RETURNING id, state, due_at AS "dueAt"`,
      [input.days, queueId, user.id]
    );
    if (!result.rows[0]) throw new AppError('review_queue_item_not_found', 'Review queue item was not found', 404);
    return { queueItem: result.rows[0] };
  });

  app.get('/api/v1/discovery/overview', async (request) => {
    const user = await requireUser(request);
    const input = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(request.query);
    const [topics, tags, timeline] = await Promise.all([
      pool.query(
        `SELECT topic, count(*)::int AS count
         FROM knowledge_items i CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(i.topics, '[]'::jsonb)) topic
         WHERE i.owner_id = $1 AND i.deleted_at IS NULL
         GROUP BY topic ORDER BY count DESC, topic LIMIT $2`,
        [user.id, input.limit]
      ),
      pool.query(
        `SELECT t.name, count(*)::int AS count
         FROM tags t JOIN item_tags it ON it.tag_id = t.id
         JOIN knowledge_items i ON i.id = it.item_id
         WHERE t.owner_id = $1 AND i.deleted_at IS NULL
         GROUP BY t.name ORDER BY count DESC, t.name LIMIT $2`,
        [user.id, input.limit]
      ),
      pool.query(
        `SELECT date_trunc('day', i.created_at) AS day, count(*)::int AS count,
                COALESCE(json_agg(json_build_object('id', i.id, 'title', i.title) ORDER BY i.created_at DESC)
                  FILTER (WHERE i.id IS NOT NULL), '[]') AS items
         FROM knowledge_items i
         WHERE i.owner_id = $1 AND i.deleted_at IS NULL
         GROUP BY date_trunc('day', i.created_at)
         ORDER BY day DESC LIMIT $2`,
        [user.id, Math.min(input.limit, 60)]
      )
    ]);
    return { topics: topics.rows, tags: tags.rows, timeline: timeline.rows };
  });

  app.post('/api/v1/feedback', async (request, reply) => {
    const user = await requireUser(request);
    const input = z.object({
      itemId: z.string().uuid().optional(),
      messageId: z.string().uuid().optional(),
      eventType: z.enum(['helpful', 'irrelevant', 'citation_error']),
      metadata: z.record(z.string(), z.unknown()).default({})
    }).parse(request.body);
    if (!input.itemId && !input.messageId) {
      throw new AppError('feedback_target_required', 'Feedback must reference an item or message', 400);
    }
    const result = await pool.query(
      `INSERT INTO feedback_events (owner_id, item_id, message_id, event_type, metadata)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       RETURNING id, item_id AS "itemId", message_id AS "messageId",
                 event_type AS "eventType", metadata, created_at AS "createdAt"`,
      [user.id, input.itemId ?? null, input.messageId ?? null, input.eventType, JSON.stringify(input.metadata)]
    );
    return reply.status(201).send({ feedback: result.rows[0] });
  });

  app.get('/api/v1/feedback/summary', async (request) => {
    const user = await requireUser(request);
    const result = await pool.query(
      `SELECT event_type AS "eventType", count(*)::int AS count
       FROM feedback_events WHERE owner_id = $1 GROUP BY event_type ORDER BY event_type`,
      [user.id]
    );
    return { feedback: result.rows };
  });

  app.get('/api/v1/evaluations/sets', async (request) => {
    const user = await requireUser(request);
    const result = await pool.query(
      `SELECT s.id, s.name, s.description, s.created_at AS "createdAt",
              count(q.id)::int AS "questionCount"
       FROM evaluation_sets s LEFT JOIN evaluation_questions q ON q.set_id = s.id
       WHERE s.owner_id = $1 GROUP BY s.id ORDER BY s.created_at DESC`,
      [user.id]
    );
    return { sets: result.rows };
  });

  app.post('/api/v1/evaluations/sets', async (request, reply) => {
    const user = await requireUser(request);
    const input = z.object({
      name: z.string().trim().min(1).max(160),
      description: z.string().trim().max(500).default('')
    }).parse(request.body);
    const result = await pool.query(
      `INSERT INTO evaluation_sets (owner_id, name, description)
       VALUES ($1, $2, $3)
       ON CONFLICT (owner_id, name) DO UPDATE SET description = EXCLUDED.description
       RETURNING id, name, description, created_at AS "createdAt"`,
      [user.id, input.name, input.description]
    );
    return reply.status(201).send({ set: result.rows[0] });
  });

  app.post('/api/v1/evaluations/sets/import', async (request, reply) => {
    const user = await requireUser(request);
    const input = z.object({
      name: z.string().trim().min(1).max(160),
      description: z.string().trim().max(500).default(''),
      questions: z.array(evaluationQuestionSchema).min(1).max(2_000)
    }).parse(request.body);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const set = await client.query<{ id: string }>(
        `INSERT INTO evaluation_sets (owner_id, name, description)
         VALUES ($1, $2, $3)
         ON CONFLICT (owner_id, name) DO UPDATE SET description = EXCLUDED.description
         RETURNING id`,
        [user.id, input.name, input.description]
      );
      for (const question of input.questions) {
        await client.query(
          `INSERT INTO evaluation_questions
             (owner_id, set_id, question, expected_answer, expected_item_ids)
           VALUES ($1, $2, $3, $4, $5::uuid[])`,
          [user.id, set.rows[0].id, question.question, question.expectedAnswer ?? null, question.expectedItemIds]
        );
      }
      await client.query('COMMIT');
      return reply.status(201).send({ setId: set.rows[0].id, imported: input.questions.length });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });

  app.post('/api/v1/evaluations/sets/:setId/questions', async (request, reply) => {
    const user = await requireUser(request);
    const { setId } = request.params as { setId: string };
    const set = await pool.query(`SELECT id FROM evaluation_sets WHERE id = $1 AND owner_id = $2`, [setId, user.id]);
    if (!set.rows[0]) throw new AppError('evaluation_set_not_found', 'Evaluation set was not found', 404);
    const input = evaluationQuestionSchema.parse(request.body);
    const result = await pool.query(
      `INSERT INTO evaluation_questions (owner_id, set_id, question, expected_answer, expected_item_ids)
       VALUES ($1, $2, $3, $4, $5::uuid[])
       RETURNING id, question, expected_answer AS "expectedAnswer",
                 expected_item_ids AS "expectedItemIds", created_at AS "createdAt"`,
      [user.id, setId, input.question, input.expectedAnswer ?? null, input.expectedItemIds]
    );
    return reply.status(201).send({ question: result.rows[0] });
  });

  app.post('/api/v1/evaluations/runs', async (request) => {
    const user = await requireUser(request);
    const input = z.object({ setId: z.string().uuid() }).parse(request.body);
    const set = await pool.query(`SELECT id FROM evaluation_sets WHERE id = $1 AND owner_id = $2`, [input.setId, user.id]);
    if (!set.rows[0]) throw new AppError('evaluation_set_not_found', 'Evaluation set was not found', 404);
    const questions = await pool.query(
      `SELECT id, question, expected_item_ids AS "expectedItemIds"
       FROM evaluation_questions WHERE set_id = $1 AND owner_id = $2 ORDER BY created_at`,
      [input.setId, user.id]
    );
    const run = await pool.query(
      `INSERT INTO evaluation_runs (owner_id, set_id, status)
       VALUES ($1, $2, 'running') RETURNING id`,
      [user.id, input.setId]
    );
    const runId = run.rows[0].id as string;
    const metrics = { recallAt10: 0, citationAccuracy: null as number | null, abstentionRate: 0, latencyMs: 0, questionCount: questions.rows.length };
    let recallTotal = 0;
    let citationTotal = 0;
    let citationCount = 0;
    let abstainedCount = 0;
    let latencyTotal = 0;
    try {
      for (const question of questions.rows) {
        const startedAt = Date.now();
        const evidenceRows = await findItems(user.id, {
          q: question.question, view: 'all', limit: 10, offset: 0
        });
        const evidence = evidenceRows.map((item) => ({
          id: item.id as string,
          title: item.title as string,
          body: item.body as string,
          sourceUrl: item.sourceUrl as string | null,
          sourceTitle: item.title as string,
          sourceDomain: item.sourceDomain as string | null
        }));
        const generated = await answerWithEvidence(user.id, question.question, evidence);
        const expected = question.expectedItemIds as string[];
        const retrievedIds = evidence.map((item) => item.id);
        const intersection = retrievedIds.filter((id) => expected.includes(id));
        const recall = expected.length ? intersection.length / expected.length : null;
        const citationCorrect = expected.length ? intersection.length > 0 : null;
        const abstained = evidence.length === 0;
        const latency = Date.now() - startedAt;
        if (recall !== null) recallTotal += recall;
        if (citationCorrect !== null) {
          citationTotal += citationCorrect ? 1 : 0;
          citationCount += 1;
        }
        if (abstained) abstainedCount += 1;
        latencyTotal += latency;
        await pool.query(
          `INSERT INTO evaluation_results
             (owner_id, run_id, question_id, answer, retrieved_item_ids,
              recall_at_10, citation_correct, abstained, latency_ms, retrieval_channels, citations)
           VALUES ($1, $2, $3, $4, $5::uuid[], $6, $7, $8, $9, $10::jsonb, $11::jsonb)`,
          [
            user.id, runId, question.id, generated.answer, retrievedIds, recall,
            citationCorrect, abstained, latency,
            JSON.stringify({ keyword: true, vector: true, hybrid: true }),
            JSON.stringify(evidence.map((item) => ({ itemId: item.id, title: item.title, excerpt: item.body.slice(0, 360) })))
          ]
        );
      }
      const count = questions.rows.length || 1;
      metrics.recallAt10 = recallTotal / count;
      metrics.citationAccuracy = citationCount ? citationTotal / citationCount : null;
      metrics.abstentionRate = abstainedCount / count;
      metrics.latencyMs = latencyTotal / count;
      await pool.query(
        `UPDATE evaluation_runs SET status = 'completed', metrics = $1::jsonb, completed_at = now()
         WHERE id = $2 AND owner_id = $3`,
        [JSON.stringify(metrics), runId, user.id]
      );
    } catch (error) {
      await pool.query(
        `UPDATE evaluation_runs SET status = 'failed', metrics = $1::jsonb, completed_at = now()
         WHERE id = $2 AND owner_id = $3`,
        [JSON.stringify({ error: error instanceof Error ? error.message : 'evaluation failed' }), runId, user.id]
      );
      throw error;
    }
    return { runId, metrics };
  });

  app.get('/api/v1/evaluations/runs/:runId', async (request) => {
    const user = await requireUser(request);
    const { runId } = request.params as { runId: string };
    const run = await pool.query(
      `SELECT id, set_id AS "setId", status, metrics, created_at AS "createdAt", completed_at AS "completedAt"
       FROM evaluation_runs WHERE id = $1 AND owner_id = $2`,
      [runId, user.id]
    );
    if (!run.rows[0]) throw new AppError('evaluation_run_not_found', 'Evaluation run was not found', 404);
    const results = await pool.query(
      `SELECT id, question_id AS "questionId", answer, retrieved_item_ids AS "retrievedItemIds",
              recall_at_10 AS "recallAt10", citation_correct AS "citationCorrect",
              abstained, latency_ms AS "latencyMs", retrieval_channels AS "retrievalChannels",
              citations, created_at AS "createdAt"
       FROM evaluation_results WHERE run_id = $1 AND owner_id = $2 ORDER BY created_at`,
      [runId, user.id]
    );
    return { run: run.rows[0], results: results.rows };
  });

  app.get('/api/v1/evaluations/runs/:runId/export', async (request, reply) => {
    const user = await requireUser(request);
    const { runId } = request.params as { runId: string };
    const result = await pool.query(
      `SELECT q.question, r.recall_at_10 AS "recallAt10",
              r.citation_correct AS "citationCorrect", r.abstained,
              r.latency_ms AS "latencyMs", r.retrieval_channels AS "retrievalChannels"
       FROM evaluation_results r JOIN evaluation_questions q ON q.id = r.question_id
       WHERE r.run_id = $1 AND r.owner_id = $2 ORDER BY r.created_at`,
      [runId, user.id]
    );
    const csvCell = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const csv = [
      ['question', 'recall_at_10', 'citation_correct', 'abstained', 'latency_ms', 'retrieval_channels'].join(','),
      ...result.rows.map((row) => [
        csvCell(row.question),
        csvCell(row.recallAt10),
        csvCell(row.citationCorrect),
        csvCell(row.abstained),
        csvCell(row.latencyMs),
        csvCell(JSON.stringify(row.retrievalChannels))
      ].join(','))
    ].join('\n');
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="memodock-evaluation-${runId}.csv"`)
      .send(csv);
  });

  app.get('/api/v1/settings/providers', async (request) => {
    const user = await requireSessionUser(request);
    const result = await pool.query(
      `SELECT provider, base_url AS "baseUrl", model, embedding_model AS "embeddingModel",
              embedding_version AS "embeddingVersion", embedding_dimensions AS "embeddingDimensions",
              reranker_model AS "rerankerModel", ocr_model AS "ocrModel",
              transcribe_model AS "transcribeModel", is_default AS "isDefault",
              (encrypted_api_key IS NOT NULL AND encrypted_api_key <> '') AS "hasApiKey",
              updated_at AS "updatedAt"
       FROM provider_settings WHERE owner_id = $1 ORDER BY is_default DESC, provider`,
      [user.id]
    );
    return { providers: result.rows };
  });

  app.put('/api/v1/settings/providers/:provider', async (request) => {
    const user = await requireSessionUser(request);
    const { provider } = request.params as { provider: string };
    const providerName = z.enum(['openai-compatible', 'anthropic', 'ollama', 'custom', 'none']).parse(provider);
    const input = z.object({
      baseUrl: z.string().url().optional(),
      model: z.string().trim().max(200).optional(),
      embeddingModel: z.string().trim().max(200).optional(),
      embeddingVersion: z.string().trim().max(80).optional(),
      embeddingDimensions: z.number().int().positive().max(16_384).optional(),
      rerankerModel: z.string().trim().max(200).optional(),
      ocrModel: z.string().trim().max(200).optional(),
      transcribeModel: z.string().trim().max(200).optional(),
      apiKey: z.string().max(500).optional(),
      isDefault: z.boolean().default(true)
    }).parse(request.body);
    if (input.embeddingDimensions && input.embeddingDimensions !== EMBEDDING_DIMENSIONS) {
      throw new AppError(
        'embedding_dimension_unsupported',
        `This PostgreSQL vector index requires ${EMBEDDING_DIMENSIONS} dimensions`,
        400
      );
    }
    const previous = await pool.query<{
      embeddingModel: string | null;
      embeddingVersion: string | null;
      embeddingDimensions: number | null;
    }>(
      `SELECT embedding_model AS "embeddingModel", embedding_version AS "embeddingVersion",
              embedding_dimensions AS "embeddingDimensions"
       FROM provider_settings WHERE owner_id = $1 AND provider = $2`,
      [user.id, providerName]
    );
    if (input.baseUrl) {
      await assertProviderUrlSafe(
        input.baseUrl,
        providerName === 'custom' ? 'openai-compatible' : providerName,
        { allowedPrivateHosts: providerName === 'ollama' ? allowedOllamaHosts() : [] }
      );
    }
    const encryptedApiKey = input.apiKey ? encryptProviderKey(input.apiKey) : '';
    const result = await pool.query(
      `INSERT INTO provider_settings
        (owner_id, provider, base_url, model, embedding_model, embedding_version,
         embedding_dimensions, reranker_model, ocr_model, transcribe_model,
         encrypted_api_key, is_default)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NULLIF($11, ''), $12)
       ON CONFLICT (owner_id, provider) DO UPDATE SET
         base_url = EXCLUDED.base_url,
         model = EXCLUDED.model,
         embedding_model = EXCLUDED.embedding_model,
         embedding_version = EXCLUDED.embedding_version,
         embedding_dimensions = EXCLUDED.embedding_dimensions,
         reranker_model = EXCLUDED.reranker_model,
         ocr_model = EXCLUDED.ocr_model,
         transcribe_model = EXCLUDED.transcribe_model,
         encrypted_api_key = COALESCE(NULLIF(EXCLUDED.encrypted_api_key, ''), provider_settings.encrypted_api_key),
         is_default = EXCLUDED.is_default
       RETURNING provider, base_url AS "baseUrl", model, embedding_model AS "embeddingModel",
                 embedding_version AS "embeddingVersion", embedding_dimensions AS "embeddingDimensions",
                 reranker_model AS "rerankerModel", ocr_model AS "ocrModel",
                 transcribe_model AS "transcribeModel", is_default AS "isDefault",
                 (encrypted_api_key IS NOT NULL AND encrypted_api_key <> '') AS "hasApiKey"`,
      [
        user.id, providerName, input.baseUrl ?? null, input.model ?? null,
        input.embeddingModel ?? 'local-hash', input.embeddingVersion ?? '1',
        input.embeddingDimensions ?? EMBEDDING_DIMENSIONS, input.rerankerModel ?? null,
        input.ocrModel ?? null, input.transcribeModel ?? null,
        encryptedApiKey, input.isDefault
      ]
    );
    if (input.isDefault) {
      await pool.query(`UPDATE provider_settings SET is_default = false WHERE owner_id = $1 AND provider <> $2`, [user.id, providerName]);
    }
    const changedEmbedding = previous.rows[0]
      && (
        previous.rows[0].embeddingModel !== (input.embeddingModel ?? 'local-hash')
        || previous.rows[0].embeddingVersion !== (input.embeddingVersion ?? '1')
        || previous.rows[0].embeddingDimensions !== (input.embeddingDimensions ?? EMBEDDING_DIMENSIONS)
      );
    let reembeddingQueued = 0;
    if (changedEmbedding) {
      const queued = await pool.query(
        `INSERT INTO processing_jobs (owner_id, item_id, job_type, status)
         SELECT $1, i.id, 'reembed', 'pending'
         FROM knowledge_items i
         WHERE i.owner_id = $1 AND i.deleted_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM processing_jobs p
             WHERE p.owner_id = i.owner_id AND p.item_id = i.id
               AND p.job_type = 'reembed' AND p.status IN ('pending', 'running')
           )`,
        [user.id]
      );
      reembeddingQueued = queued.rowCount ?? 0;
    }
    return { provider: result.rows[0], reembeddingQueued };
  });

  app.delete('/api/v1/settings/providers/:provider', async (request, reply) => {
    const user = await requireSessionUser(request);
    const { provider } = request.params as { provider: string };
    const providerName = z.enum(['openai-compatible', 'anthropic', 'ollama', 'custom', 'none']).parse(provider);
    await pool.query('DELETE FROM provider_settings WHERE owner_id = $1 AND provider = $2', [user.id, providerName]);
    return reply.status(204).send();
  });

  app.get('/api/v1/settings/providers/active', async (request) => {
    const user = await requireSessionUser(request);
    const setting = await getProviderConfig(user.id);
    return {
      provider: setting.provider,
      model: setting.chatModel,
      embeddingModel: setting.embeddingModel,
      embeddingVersion: setting.embeddingVersion,
      embeddingDimensions: setting.embeddingDimensions,
      capabilities: ['chat', 'embedding', 'reranker', 'ocr', 'transcribe'],
      fingerprint: providerFingerprint(setting),
      hasApiKey: Boolean(setting.apiKey)
    };
  });

  app.get('/api/v1/settings/privacy', async (request) => {
    const user = await requireSessionUser(request);
    const policy = await getPrivacyPolicy(user.id);
    return {
      policy,
      visiblePolicy: {
        cloudProcessing: policy.cloudAllowed ? 'allowed by policy' : 'disabled',
        defaultChannel: policy.localFirst ? 'local' : 'provider',
        sensitiveContent: policy.cloudContentScope === 'all' ? 'allowed' : 'local only'
      }
    };
  });

  app.put('/api/v1/settings/privacy', async (request) => {
    const user = await requireSessionUser(request);
    const input = z.object({
      cloudAllowed: z.boolean(),
      localFirst: z.boolean(),
      cloudContentScope: z.enum(['all', 'standard_only']),
      defaultPrivacyClass: z.enum(['standard', 'sensitive', 'local_only'])
    }).parse(request.body);
    const result = await pool.query(
      `INSERT INTO privacy_policies
        (owner_id, cloud_allowed, local_first, cloud_content_scope, default_privacy_class)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (owner_id) DO UPDATE SET
         cloud_allowed = EXCLUDED.cloud_allowed,
         local_first = EXCLUDED.local_first,
         cloud_content_scope = EXCLUDED.cloud_content_scope,
         default_privacy_class = EXCLUDED.default_privacy_class
       RETURNING cloud_allowed AS "cloudAllowed", local_first AS "localFirst",
                 cloud_content_scope AS "cloudContentScope",
                 default_privacy_class AS "defaultPrivacyClass"`,
      [user.id, input.cloudAllowed, input.localFirst, input.cloudContentScope, input.defaultPrivacyClass]
    );
    return { policy: result.rows[0] };
  });

  app.post('/api/v1/settings/api-tokens', async (request, reply) => {
    const user = await requireSessionUser(request);
    const input = z.object({
      name: z.string().trim().min(1).max(80),
      scopes: z.array(z.enum(['items:read', 'items:write', 'search:read', 'sync:read', 'sync:write'])).min(1).max(5).default(['items:read'])
    }).parse(request.body);
    const token = rawToken();
    const result = await pool.query(
      `INSERT INTO api_tokens (owner_id, name, token_hash, token_prefix, scopes)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, token_prefix AS "tokenPrefix", scopes, created_at AS "createdAt"`,
      [user.id, input.name, tokenHash(token), token.slice(0, 12), input.scopes]
    );
    return reply.status(201).send({ token, apiToken: result.rows[0] });
  });

  app.get('/api/v1/settings/api-tokens', async (request) => {
    const user = await requireSessionUser(request);
    const result = await pool.query(
      `SELECT id, name, token_prefix AS "tokenPrefix", scopes,
              created_at AS "createdAt", last_used_at AS "lastUsedAt"
       FROM api_tokens WHERE owner_id = $1 AND revoked_at IS NULL
       ORDER BY created_at DESC`,
      [user.id]
    );
    return { apiTokens: result.rows };
  });

  app.delete('/api/v1/settings/api-tokens/:tokenId', async (request, reply) => {
    const user = await requireSessionUser(request);
    const { tokenId } = request.params as { tokenId: string };
    await pool.query(
      `UPDATE api_tokens SET revoked_at = now()
       WHERE id = $1 AND owner_id = $2 AND revoked_at IS NULL`,
      [tokenId, user.id]
    );
    return reply.status(204).send();
  });

  app.post('/api/v1/items/:itemId/share', async (request, reply) => {
    const user = await requireUser(request, 'items:write');
    const { itemId } = request.params as { itemId: string };
    await requireItem(user.id, itemId);
    const input = z.object({ expiresAt: z.string().datetime().nullable().optional() }).parse(request.body ?? {});
    const token = `mds_${randomUUID().replaceAll('-', '')}${randomUUID().replaceAll('-', '')}`;
    const result = await pool.query(
      `INSERT INTO public_shares (owner_id, item_id, token_hash, token_prefix, expires_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (owner_id, item_id) DO UPDATE SET
         token_hash = EXCLUDED.token_hash,
         token_prefix = EXCLUDED.token_prefix,
         expires_at = EXCLUDED.expires_at,
         revoked_at = NULL,
         created_at = now()
       RETURNING id, access_scope AS "accessScope", created_at AS "createdAt", expires_at AS "expiresAt"`,
      [user.id, itemId, tokenHash(token), token.slice(0, 12), input.expiresAt ?? null]
    );
    const share = result.rows[0];
    return reply.status(201).send({
      share: {
        ...share,
        enabled: true,
        readOnly: true,
        shareUrl: `${config.PUBLIC_APP_ORIGIN}/share/${token}`,
        revokeEndpoint: `/api/v1/items/${itemId}/share`
      }
    });
  });

  app.get('/api/v1/items/:itemId/share', async (request) => {
    const user = await requireUser(request, 'items:read');
    const { itemId } = request.params as { itemId: string };
    await requireItem(user.id, itemId);
    const result = await pool.query(
      `SELECT id, access_scope AS "accessScope", token_prefix AS "tokenPrefix",
              created_at AS "createdAt", expires_at AS "expiresAt"
       FROM public_shares
       WHERE owner_id = $1 AND item_id = $2 AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > now())`,
      [user.id, itemId]
    );
    return {
      enabled: Boolean(result.rows[0]),
      share: result.rows[0] ? {
        ...result.rows[0],
        readOnly: true,
        revokeEndpoint: `/api/v1/items/${itemId}/share`
      } : null
    };
  });

  app.delete('/api/v1/items/:itemId/share', async (request, reply) => {
    const user = await requireUser(request, 'items:write');
    const { itemId } = request.params as { itemId: string };
    await requireItem(user.id, itemId);
    await pool.query(
      `UPDATE public_shares SET revoked_at = now()
       WHERE owner_id = $1 AND item_id = $2 AND revoked_at IS NULL`,
      [user.id, itemId]
    );
    return reply.status(204).send();
  });

  app.get('/api/v1/public/shares/:token', async (request) => {
    const { token } = request.params as { token: string };
    if (!/^mds_[a-f0-9]{64}$/.test(token)) {
      throw new AppError('share_not_found', 'This share is unavailable', 404);
    }
    const result = await pool.query(
      `SELECT i.id, i.title, i.body, i.source_url AS "sourceUrl",
              i.source_domain AS "sourceDomain", i.created_at AS "createdAt",
              i.updated_at AS "updatedAt", s.access_scope AS "accessScope"
       FROM public_shares s
       JOIN knowledge_items i ON i.id = s.item_id AND i.owner_id = s.owner_id
       WHERE s.token_hash = $1 AND s.revoked_at IS NULL
         AND (s.expires_at IS NULL OR s.expires_at > now())
         AND i.deleted_at IS NULL`,
      [tokenHash(token)]
    );
    if (!result.rows[0]) throw new AppError('share_not_found', 'This share is unavailable', 404);
    return { share: result.rows[0] };
  });

  app.post('/api/v1/items/:itemId/shares', async (request, reply) => {
    const user = await requireUser(request, 'items:write');
    const { itemId } = request.params as { itemId: string };
    await requireItem(user.id, itemId);
    const input = z.object({
      granteeEmail: z.string().email().transform((value) => value.toLowerCase()),
      permission: z.enum(['read', 'write']).default('read')
    }).parse(request.body);
    const grantee = await pool.query<{ id: string; email: string; displayName: string }>(
      `SELECT id, email, display_name AS "displayName"
       FROM users WHERE email = $1 AND deleted_at IS NULL`,
      [input.granteeEmail]
    );
    if (!grantee.rows[0] || grantee.rows[0].id === user.id) {
      throw new AppError('share_recipient_not_found', 'Choose another existing MemoDock account', 404);
    }
    const result = await pool.query(
      `INSERT INTO item_shares (owner_id, item_id, grantee_user_id, permission, revoked_at)
       VALUES ($1, $2, $3, $4, NULL)
       ON CONFLICT (item_id, grantee_user_id) DO UPDATE SET
         owner_id = EXCLUDED.owner_id, permission = EXCLUDED.permission, revoked_at = NULL
       RETURNING id, permission, created_at AS "createdAt"`,
      [user.id, itemId, grantee.rows[0].id, input.permission]
    );
    return reply.status(201).send({ share: { ...result.rows[0], grantee: grantee.rows[0] } });
  });

  app.get('/api/v1/items/:itemId/shares', async (request) => {
    const user = await requireUser(request, 'items:read');
    const { itemId } = request.params as { itemId: string };
    await requireItem(user.id, itemId);
    const result = await pool.query(
      `SELECT s.id, s.permission, s.created_at AS "createdAt",
              u.email, u.display_name AS "displayName"
       FROM item_shares s JOIN users u ON u.id = s.grantee_user_id
       WHERE s.owner_id = $1 AND s.item_id = $2 AND s.revoked_at IS NULL
       ORDER BY s.created_at DESC`,
      [user.id, itemId]
    );
    return { shares: result.rows };
  });

  app.delete('/api/v1/items/:itemId/shares/:shareId', async (request, reply) => {
    const user = await requireUser(request, 'items:write');
    const { itemId, shareId } = request.params as { itemId: string; shareId: string };
    await pool.query(
      `UPDATE item_shares SET revoked_at = now()
       WHERE id = $1 AND item_id = $2 AND owner_id = $3 AND revoked_at IS NULL`,
      [shareId, itemId, user.id]
    );
    return reply.status(204).send();
  });

  app.get('/api/v1/shared-items', async (request) => {
    const user = await requireUser(request, 'items:read');
    const result = await pool.query(
      `SELECT i.id, i.title, i.body, i.type, i.content_format AS "contentFormat",
              i.source_url AS "sourceUrl", i.source_domain AS "sourceDomain",
              i.created_at AS "createdAt", i.updated_at AS "updatedAt",
              s.permission, u.email AS "ownerEmail", u.display_name AS "ownerDisplayName"
       FROM item_shares s
       JOIN knowledge_items i ON i.id = s.item_id AND i.owner_id = s.owner_id
       JOIN users u ON u.id = s.owner_id
       WHERE s.grantee_user_id = $1 AND s.revoked_at IS NULL AND i.deleted_at IS NULL
       ORDER BY i.updated_at DESC`,
      [user.id]
    );
    return { items: result.rows };
  });

  app.get('/api/v1/account/backup', async (request, reply) => {
    await requireUser(request, 'items:read');
    const format = z.enum(['json', 'markdown', 'zip']).parse((request.query as { format?: string }).format ?? 'zip');
    const headers: Record<string, string> = {};
    if (typeof request.headers.cookie === 'string') headers.cookie = request.headers.cookie;
    if (typeof request.headers.authorization === 'string') headers.authorization = request.headers.authorization;
    return app.inject({
      method: 'GET',
      url: `/api/v1/export?format=${format}`,
      headers
    }).then((response) => {
      reply.code(response.statusCode);
      for (const [name, value] of Object.entries(response.headers)) {
        if (typeof value === 'string') reply.header(name, value);
      }
      return reply.send(response.rawPayload);
    });
  });

  app.delete('/api/v1/auth/account', async (request, reply) => {
    const user = await requireUser(request);
    if (user.authMethod !== 'session') throw new AppError('session_required', 'Account deletion requires the signed-in session', 403);
    const input = z.object({ password: z.string().min(12).max(128), confirmEmail: z.string().email() }).parse(request.body);
    if (input.confirmEmail.toLowerCase() !== user.email || !(await verifyPassword(input.password, (await pool.query<{ passwordHash: string }>(
      `SELECT password_hash AS "passwordHash" FROM users WHERE id = $1 AND deleted_at IS NULL`,
      [user.id]
    )).rows[0]?.passwordHash ?? ''))) {
      throw new AppError('account_confirmation_failed', 'Password and email confirmation did not match', 403);
    }
    await pool.query('DELETE FROM users WHERE id = $1', [user.id]);
    reply.clearCookie(config.SESSION_COOKIE_NAME, { path: '/' });
    return reply.status(204).send();
  });

  app.get('/api/v1/sync/status', async (request) => {
    const user = await requireUser(request, 'sync:read');
    const result = await pool.query(
      `SELECT count(*) FILTER (WHERE status = 'pending')::int AS "pendingEvents",
              count(*) FILTER (WHERE status = 'failed')::int AS "failedEvents",
              max(created_at) AS "lastEventAt"
       FROM sync_events WHERE owner_id = $1`,
      [user.id]
    );
    const index = await pool.query(
      `SELECT count(*) FILTER (WHERE index_status = 'pending')::int AS "pending",
              count(*) FILTER (WHERE index_status = 'failed')::int AS "failed"
       FROM knowledge_items WHERE owner_id = $1 AND deleted_at IS NULL`,
      [user.id]
    );
    return { sync: result.rows[0], index: index.rows[0] };
  });

  app.get('/api/v1/sync/pull', async (request) => {
    const user = await requireUser(request, 'sync:read');
    const input = z.object({ since: z.string().datetime().optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(request.query);
    const result = await pool.query(
      `SELECT id, client_event_id AS "clientEventId", entity_type AS "entityType",
              entity_id AS "entityId", operation, payload, status, created_at AS "createdAt"
       FROM sync_events WHERE owner_id = $1 AND ($2::timestamptz IS NULL OR created_at > $2::timestamptz)
       ORDER BY created_at LIMIT $3`,
      [user.id, input.since ?? null, input.limit]
    );
    return { events: result.rows, serverTime: new Date().toISOString() };
  });

  app.post('/api/v1/sync/push', async (request) => {
    const user = await requireUser(request, 'sync:write');
    const input = z.object({
      events: z.array(z.object({
        clientEventId: z.string().min(8).max(200),
        entityType: z.literal('item'),
        entityId: z.string().uuid().optional(),
        operation: z.enum(['create', 'update', 'delete']),
        payload: z.record(z.string(), z.unknown()).default({})
      })).max(100)
    }).parse(request.body);
    const accepted: string[] = [];
    const failed: Array<{ clientEventId: string; message: string }> = [];
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const event of input.events) {
        const inserted = await client.query(
          `INSERT INTO sync_events (owner_id, client_event_id, entity_type, entity_id, operation, payload, status, processed_at)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'processed', now())
           ON CONFLICT (owner_id, client_event_id) DO NOTHING RETURNING id`,
          [user.id, event.clientEventId, event.entityType, event.entityId ?? null, event.operation, JSON.stringify(event.payload)]
        );
        if (inserted.rows.length === 0) {
          accepted.push(event.clientEventId);
          continue;
        }
        try {
          if (event.operation === 'create') {
            const itemInput = itemSchema.parse(event.payload);
            const policy = await getPrivacyPolicy(user.id);
            const privacyClass = normalizePrivacyClass(itemInput.privacyClass, policy.defaultPrivacyClass);
            const source = normalizedSource(itemInput.sourceUrl);
            const embedding = await embeddingForItem(user.id, itemInput.title, itemInput.body);
            const created = await client.query(
              `INSERT INTO knowledge_items
                (owner_id, title, body, type, content_format, source_url, normalized_url, source_domain,
                 source_title, source_author, source_published_at, source_metadata, capture_method,
                 content_hash, embedding, embedding_model, embedding_version, embedding_dimensions,
                 privacy_class, capture_status, index_status)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13,
                       $14, $15::vector, $16, $17, $18, $19, 'captured', 'indexed')
               RETURNING id`,
              [user.id, itemInput.title, itemInput.body, itemInput.type, itemInput.contentFormat,
               source.sourceUrl, source.normalizedUrl, source.sourceDomain,
               itemInput.sourceTitle ?? null, itemInput.sourceAuthor ?? null, itemInput.sourcePublishedAt ?? null,
               JSON.stringify(itemInput.sourceMetadata), itemInput.captureMethod,
               contentHash(itemInput.title, itemInput.body, itemInput.sourceUrl), embedding.vector,
               embedding.model, embedding.version, embedding.dimensions, privacyClass]
            );
            await client.query(
              `INSERT INTO item_revisions (item_id, owner_id, title, body, revision_number)
               VALUES ($1, $2, $3, $4, 1)`,
              [created.rows[0].id, user.id, itemInput.title, itemInput.body]
            );
          } else if (event.operation === 'update' && event.entityId) {
            const patch = itemPatchSchema.parse(event.payload);
            const existing = await itemById(user.id, event.entityId);
            if (!existing) throw new AppError('item_not_found', 'Content was not found', 404);
            const nextTitle = patch.title ?? existing.title;
            const nextBody = patch.body ?? existing.body;
            const nextPrivacyClass = normalizePrivacyClass(patch.privacyClass, existing.privacyClass as PrivacyClass);
            const embedding = await embeddingForItem(user.id, nextTitle, nextBody);
            await client.query(
              `UPDATE knowledge_items
               SET title = $1, body = $2, is_favorite = $3, status = $4, embedding = $5::vector,
                   embedding_model = $6, embedding_version = $7, embedding_dimensions = $8,
                   privacy_class = $9
               WHERE id = $10 AND owner_id = $11`,
              [nextTitle, nextBody, patch.isFavorite ?? existing.isFavorite, patch.status ?? existing.status,
               embedding.vector, embedding.model, embedding.version, embedding.dimensions,
               nextPrivacyClass, event.entityId, user.id]
            );
          } else if (event.operation === 'delete' && event.entityId) {
            await client.query(
              `UPDATE knowledge_items SET status = 'deleted', deleted_at = now(), index_status = 'removed'
               WHERE id = $1 AND owner_id = $2`,
              [event.entityId, user.id]
            );
          }
          accepted.push(event.clientEventId);
        } catch (error) {
          failed.push({ clientEventId: event.clientEventId, message: error instanceof Error ? error.message : '同步失败' });
          await client.query(
            `UPDATE sync_events SET status = 'failed', error_message = $1 WHERE owner_id = $2 AND client_event_id = $3`,
            [error instanceof Error ? error.message : 'sync failed', user.id, event.clientEventId]
          );
        }
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return { accepted, failed };
  });

  app.get('/api/v1/export', async (request, reply) => {
    const user = await requireUser(request, 'items:read');
    const format = z.enum(['json', 'markdown', 'zip']).parse((request.query as { format?: string }).format ?? 'json');
    const result = await pool.query(
      `SELECT i.id, i.title, i.body, i.type, i.content_format AS "contentFormat",
              i.source_url AS "sourceUrl", i.status, i.is_favorite AS "isFavorite",
              i.privacy_class AS "privacyClass",
              i.created_at AS "createdAt", i.updated_at AS "updatedAt",
              COALESCE((SELECT json_agg(t.name ORDER BY t.name) FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = i.id), '[]') AS tags,
              COALESCE((SELECT json_agg(c.name ORDER BY c.name) FROM collection_items ci JOIN collections c ON c.id = ci.collection_id WHERE ci.item_id = i.id), '[]') AS collections
       FROM knowledge_items i WHERE i.owner_id = $1 AND i.deleted_at IS NULL ORDER BY i.created_at`,
      [user.id]
    );
    if (format === 'json') {
      return reply.header('content-type', 'application/json; charset=utf-8')
        .header('content-disposition', 'attachment; filename="memodock-export.json"')
        .send(JSON.stringify({ exportedAt: new Date().toISOString(), items: result.rows }, null, 2));
    }
    const markdown = exportMarkdown(result.rows);
    if (format === 'markdown') {
      return reply.header('content-type', 'text/markdown; charset=utf-8')
        .header('content-disposition', 'attachment; filename="memodock-export.md"')
        .send(markdown);
    }
    const archive = zipSync({
      'memodock.json': strToU8(JSON.stringify({ exportedAt: new Date().toISOString(), items: result.rows }, null, 2)),
      'memodock.md': strToU8(markdown)
    }, { level: 9 });
    reply.header('content-type', 'application/zip')
      .header('content-disposition', 'attachment; filename="memodock-export.zip"');
    return reply.send(archive);
  });

  app.post('/api/v1/import', async (request, reply) => {
    const user = await requireUser(request, 'items:write');
    let format = 'json';
    let content = '';
    let binaryContent: Buffer | null = null;
    if (request.isMultipart()) {
      const file = await request.file();
      if (!file) throw new AppError('file_required', 'Choose an import file', 400);
      binaryContent = await file.toBuffer();
      content = strFromU8(new Uint8Array(binaryContent));
      format = file.filename.toLowerCase().endsWith('.zip') ? 'zip' : file.filename.toLowerCase().endsWith('.md') ? 'markdown' : 'json';
    } else {
      const body = bodyFromRequest(request);
      format = typeof body.format === 'string' ? body.format : 'json';
      content = typeof body.content === 'string' ? body.content : JSON.stringify(body.items ?? body);
    }

    let imported: Array<{ title?: string; body: string; type?: string; contentFormat?: string; sourceUrl?: string; privacyClass?: PrivacyClass }> = [];
    if (format === 'zip') {
      const bytes = binaryContent ?? Buffer.from(content, 'base64');
      const files = unzipSync(bytes);
      const jsonEntry = Object.keys(files).find((name) => name.endsWith('.json'));
      if (!jsonEntry) throw new AppError('invalid_import', 'ZIP did not contain a JSON export', 400);
      content = strFromU8(files[jsonEntry]);
      format = 'json';
    }
    if (format === 'markdown' || format === 'md') {
      imported = parseImportedMarkdown(content);
    } else {
      const parsed = JSON.parse(content) as { items?: typeof imported } | typeof imported;
      imported = Array.isArray(parsed) ? parsed : parsed.items ?? [];
    }
    if (imported.length > 2_000) throw new AppError('import_too_large', 'Import is limited to 2,000 items', 413);

    const client = await pool.connect();
    let count = 0;
    try {
      await client.query('BEGIN');
      for (const raw of imported) {
        const input = itemSchema.parse({
          title: raw.title ?? '',
          body: raw.body ?? '',
          type: raw.type ?? 'note',
          contentFormat: raw.contentFormat ?? (format === 'markdown' ? 'markdown' : 'plain'),
          sourceUrl: raw.sourceUrl,
          privacyClass: raw.privacyClass
        });
        const policy = await getPrivacyPolicy(user.id);
        const privacyClass = normalizePrivacyClass(input.privacyClass, policy.defaultPrivacyClass);
        const source = normalizedSource(input.sourceUrl);
        const embedding = await embeddingForItem(user.id, input.title, input.body);
        const created = await client.query(
          `INSERT INTO knowledge_items
            (owner_id, title, body, type, content_format, source_url, normalized_url, source_domain,
             content_hash, embedding, embedding_model, embedding_version, embedding_dimensions,
             privacy_class, capture_status, index_status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::vector, $11, $12, $13, $14, 'captured', 'indexed')
           RETURNING id`,
          [user.id, input.title, input.body, input.type, input.contentFormat,
           source.sourceUrl, source.normalizedUrl, source.sourceDomain,
           contentHash(input.title, input.body, input.sourceUrl),
           embedding.vector, embedding.model, embedding.version, embedding.dimensions, privacyClass]
        );
        await client.query(
          `INSERT INTO item_revisions (item_id, owner_id, title, body, revision_number)
           VALUES ($1, $2, $3, $4, 1)`,
          [created.rows[0].id, user.id, input.title, input.body]
        );
        count += 1;
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return reply.status(201).send({ imported: count });
  });
}
