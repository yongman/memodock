import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { answerWithEvidence, createConversation, lineDiff } from './ai.js';
import { config } from './config.js';
import { pool } from './db.js';
import { createLocalEmbedding, normalizeSearchText, vectorLiteral } from './embedding.js';
import { AppError } from './errors.js';
import { createSession, destroySession, hashPassword, requireUser, verifyPassword } from './auth.js';
import {
  applySiteTemplate,
  contentHash as mediaContentHash,
  splitMediaText,
  templateMatchesDomain,
  type SiteTemplateRules
} from './media.js';

const credentialsSchema = z.object({
  email: z.string().email().transform((value) => value.toLowerCase()),
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(1).max(80).optional()
});

const itemSchema = z.object({
  title: z.string().trim().max(240).default(''),
  body: z.string().max(1_000_000),
  type: z.enum(['note', 'link', 'clip', 'image', 'file']).default('note'),
  contentFormat: z.enum(['plain', 'markdown', 'code']).default('plain'),
  sourceUrl: z.string().url().max(2_048).optional(),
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

function setSessionCookie(reply: FastifyReply, token: string) {
  reply.setCookie(config.SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.NODE_ENV === 'production',
    path: '/',
    maxAge: config.SESSION_TTL_DAYS * 24 * 60 * 60
  });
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
            i.status, i.is_favorite AS "isFavorite", i.capture_status AS "captureStatus",
            i.index_status AS "indexStatus", i.index_error AS "indexError",
            i.content_hash AS "contentHash", i.created_at AS "createdAt",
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
      setSessionCookie(reply, token);
      return reply.status(201).send({ user });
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
    setSessionCookie(reply, token);
    return { user: { id: user.id, email: user.email, displayName: user.displayName } };
  });

  app.post('/api/v1/auth/logout', async (request, reply) => {
    await destroySession(request.cookies[config.SESSION_COOKIE_NAME]);
    reply.clearCookie(config.SESSION_COOKIE_NAME, { path: '/' });
    return reply.status(204).send();
  });

  app.get('/api/v1/auth/me', async (request) => ({ user: await requireUser(request) }));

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
    const user = await requireUser(request);
    const input = listQuerySchema.parse(request.query);
    return { items: await findItems(user.id, input) };
  });

  app.get('/api/v1/search', async (request) => {
    const user = await requireUser(request);
    const input = listQuerySchema.extend({ q: z.string().min(1).max(500) }).parse(request.query);
    return {
      query: normalizeSearchText(input.q),
      scope: { view: input.view, type: input.type ?? null, collectionId: input.collectionId ?? null, tagId: input.tagId ?? null },
      items: await findItems(user.id, input)
    };
  });

  app.get('/api/v1/items/:itemId', async (request) => {
    const user = await requireUser(request);
    const { itemId } = request.params as { itemId: string };
    const item = await requireItem(user.id, itemId);
    const [revisions, attachments, highlights] = await Promise.all([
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
      )
    ]);
    return { item, revisions: revisions.rows, attachments: attachments.rows, highlights: highlights.rows };
  });

  app.post('/api/v1/items', async (request, reply) => {
    const user = await requireUser(request);
    const input = itemSchema.parse(request.body);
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
    const embedding = `[${createLocalEmbedding(`${input.title}\n${input.body}`).join(',')}]`;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const itemResult = await client.query(
        `INSERT INTO knowledge_items
          (owner_id, title, body, type, content_format, source_url, normalized_url, source_domain,
           source_title, source_author, source_published_at, source_metadata, capture_method,
           content_hash, embedding, capture_status, index_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13,
                 $14, $15::vector, 'captured', 'indexed')
         RETURNING id, title, body, type, content_format AS "contentFormat",
                   source_url AS "sourceUrl", source_domain AS "sourceDomain",
                   source_title AS "sourceTitle", source_author AS "sourceAuthor",
                   source_published_at AS "sourcePublishedAt",
                   source_metadata AS "sourceMetadata", capture_method AS "captureMethod",
                   reader_status AS "readerStatus", read_progress AS "readProgress",
                   link_status AS "linkStatus", status,
                   is_favorite AS "isFavorite", capture_status AS "captureStatus",
                   index_status AS "indexStatus", created_at AS "createdAt", updated_at AS "updatedAt"`,
        [
          user.id, input.title, input.body, input.type, input.contentFormat,
          source.sourceUrl, source.normalizedUrl, source.sourceDomain,
          input.sourceTitle ?? null, input.sourceAuthor ?? capture?.author ?? null, input.sourcePublishedAt ?? null,
          JSON.stringify(sourceMetadata), captureMethod,
          contentHash(input.title, input.body, input.sourceUrl), embedding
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
      const result = await client.query(
        `UPDATE knowledge_items
         SET title = $1, body = $2, content_format = $3, source_url = $4, normalized_url = $5,
             source_domain = $6, source_title = $7, source_author = $8,
             source_published_at = $9, source_metadata = $10::jsonb, capture_method = $11,
             content_hash = $12, embedding = $13::vector,
             status = $14, is_favorite = $15, index_status = 'indexed', index_error = NULL
         WHERE id = $16 AND owner_id = $17 AND deleted_at IS NULL
         RETURNING id, title, body, type, content_format AS "contentFormat",
                   source_url AS "sourceUrl", source_domain AS "sourceDomain",
                   source_title AS "sourceTitle", source_author AS "sourceAuthor",
                   source_published_at AS "sourcePublishedAt",
                   source_metadata AS "sourceMetadata", capture_method AS "captureMethod",
                   reader_status AS "readerStatus", read_progress AS "readProgress",
                   link_status AS "linkStatus", status,
                   is_favorite AS "isFavorite", capture_status AS "captureStatus",
                   index_status AS "indexStatus", created_at AS "createdAt", updated_at AS "updatedAt"`,
        [
          nextTitle, nextBody, nextFormat, source.sourceUrl, source.normalizedUrl, source.sourceDomain,
          nextSourceTitle, nextSourceAuthor, nextSourcePublishedAt, JSON.stringify(nextSourceMetadata),
          nextCaptureMethod, contentHash(nextTitle, nextBody, nextSourceUrl ?? undefined),
          `[${createLocalEmbedding(`${nextTitle}\n${nextBody}`).join(',')}]`,
          input.status ?? current.status, input.isFavorite ?? current.isFavorite, itemId, user.id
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
    const result = await pool.query(
      `INSERT INTO attachments (item_id, owner_id, storage_key, file_name, content_type, byte_size, data)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, file_name AS "fileName", content_type AS "contentType", byte_size AS "byteSize",
                 created_at AS "createdAt"`,
      [itemId, user.id, `db:${randomUUID()}`, file.filename.slice(0, 255), file.mimetype, data.byteLength, data]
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
    return reply
      .header('content-type', attachment.contentType)
      .header('content-disposition', `inline; filename="${attachment.fileName.replace(/["\\]/g, '')}"`)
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
      score: Number(item.score ?? 0)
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
        `INSERT INTO chat_messages (conversation_id, owner_id, role, content)
         VALUES ($1, $2, 'assistant', $3) RETURNING id, role, content, created_at AS "createdAt"`,
        [conversationId, user.id, generated.answer]
      );
      const citations = [];
      for (const item of evidence) {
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
        evidenceSufficient: evidence.length > 0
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
      `INSERT INTO ai_writeback_drafts (owner_id, item_id, base_revision, proposed_title, proposed_body, diff)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       RETURNING id, item_id AS "itemId", base_revision AS "baseRevision",
                 proposed_title AS "proposedTitle", proposed_body AS "proposedBody",
                 diff, created_at AS "createdAt", expires_at AS "expiresAt"`,
      [user.id, item.id, revision.rows[0].revisionNumber, proposedTitle, proposedBody, JSON.stringify(lineDiff(item.body, proposedBody))]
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
      const nextRevision = draft.baseRevision + 1;
      const updated = await client.query(
        `UPDATE knowledge_items
         SET title = $1, body = $2, content_hash = $3, embedding = $4::vector
         WHERE id = $5 AND owner_id = $6
         RETURNING id, title, body, type, content_format AS "contentFormat",
                   source_url AS "sourceUrl", status, is_favorite AS "isFavorite",
                   created_at AS "createdAt", updated_at AS "updatedAt"`,
        [
          draft.proposedTitle, draft.proposedBody,
          contentHash(draft.proposedTitle, draft.proposedBody, item.sourceUrl ?? undefined),
          `[${createLocalEmbedding(`${draft.proposedTitle}\n${draft.proposedBody}`).join(',')}]`,
          item.id, user.id
        ]
      );
      await client.query(
        `INSERT INTO item_revisions (item_id, owner_id, title, body, revision_number)
         VALUES ($1, $2, $3, $4, $5)`,
        [item.id, user.id, draft.proposedTitle, draft.proposedBody, nextRevision]
      );
      await client.query('UPDATE ai_writeback_drafts SET committed_at = now() WHERE id = $1', [input.draftId]);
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

  app.get('/api/v1/settings/providers', async (request) => {
    const user = await requireUser(request);
    const result = await pool.query(
      `SELECT provider, base_url AS "baseUrl", model, is_default AS "isDefault",
              (encrypted_api_key IS NOT NULL AND encrypted_api_key <> '') AS "hasApiKey",
              updated_at AS "updatedAt"
       FROM provider_settings WHERE owner_id = $1 ORDER BY is_default DESC, provider`,
      [user.id]
    );
    return { providers: result.rows };
  });

  app.put('/api/v1/settings/providers/:provider', async (request) => {
    const user = await requireUser(request);
    const { provider } = request.params as { provider: string };
    const providerName = z.enum(['openai-compatible', 'anthropic', 'ollama', 'none']).parse(provider);
    const input = z.object({
      baseUrl: z.string().url().optional(),
      model: z.string().trim().max(200).optional(),
      apiKey: z.string().max(500).optional(),
      isDefault: z.boolean().default(true)
    }).parse(request.body);
    const result = await pool.query(
      `INSERT INTO provider_settings (owner_id, provider, base_url, model, encrypted_api_key, is_default)
       VALUES ($1, $2, $3, $4, NULLIF($5, ''), $6)
       ON CONFLICT (owner_id, provider) DO UPDATE SET
         base_url = EXCLUDED.base_url,
         model = EXCLUDED.model,
         encrypted_api_key = COALESCE(NULLIF(EXCLUDED.encrypted_api_key, ''), provider_settings.encrypted_api_key),
         is_default = EXCLUDED.is_default
       RETURNING provider, base_url AS "baseUrl", model, is_default AS "isDefault",
                 (encrypted_api_key IS NOT NULL AND encrypted_api_key <> '') AS "hasApiKey"`,
      [user.id, providerName, input.baseUrl ?? null, input.model ?? null, input.apiKey ?? '', input.isDefault]
    );
    if (input.isDefault) {
      await pool.query(`UPDATE provider_settings SET is_default = false WHERE owner_id = $1 AND provider <> $2`, [user.id, providerName]);
    }
    return { provider: result.rows[0] };
  });

  app.delete('/api/v1/settings/providers/:provider', async (request, reply) => {
    const user = await requireUser(request);
    const { provider } = request.params as { provider: string };
    const providerName = z.enum(['openai-compatible', 'anthropic', 'ollama', 'none']).parse(provider);
    await pool.query('DELETE FROM provider_settings WHERE owner_id = $1 AND provider = $2', [user.id, providerName]);
    return reply.status(204).send();
  });

  app.get('/api/v1/sync/status', async (request) => {
    const user = await requireUser(request);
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
    const user = await requireUser(request);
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
    const user = await requireUser(request);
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
            const source = normalizedSource(itemInput.sourceUrl);
            const embedding = `[${createLocalEmbedding(`${itemInput.title}\n${itemInput.body}`).join(',')}]`;
            const created = await client.query(
              `INSERT INTO knowledge_items
                (owner_id, title, body, type, content_format, source_url, normalized_url, source_domain,
                 source_title, source_author, source_published_at, source_metadata, capture_method,
                 content_hash, embedding, capture_status, index_status)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13,
                       $14, $15::vector, 'captured', 'indexed')
               RETURNING id`,
              [user.id, itemInput.title, itemInput.body, itemInput.type, itemInput.contentFormat,
               source.sourceUrl, source.normalizedUrl, source.sourceDomain,
               itemInput.sourceTitle ?? null, itemInput.sourceAuthor ?? null, itemInput.sourcePublishedAt ?? null,
               JSON.stringify(itemInput.sourceMetadata), itemInput.captureMethod,
               contentHash(itemInput.title, itemInput.body, itemInput.sourceUrl), embedding]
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
            await client.query(
              `UPDATE knowledge_items SET title = $1, body = $2, is_favorite = $3, status = $4, embedding = $5::vector
               WHERE id = $6 AND owner_id = $7`,
              [nextTitle, nextBody, patch.isFavorite ?? existing.isFavorite, patch.status ?? existing.status,
               `[${createLocalEmbedding(`${nextTitle}\n${nextBody}`).join(',')}]`, event.entityId, user.id]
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
    const user = await requireUser(request);
    const format = z.enum(['json', 'markdown', 'zip']).parse((request.query as { format?: string }).format ?? 'json');
    const result = await pool.query(
      `SELECT i.id, i.title, i.body, i.type, i.content_format AS "contentFormat",
              i.source_url AS "sourceUrl", i.status, i.is_favorite AS "isFavorite",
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
    const user = await requireUser(request);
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

    let imported: Array<{ title?: string; body: string; type?: string; contentFormat?: string; sourceUrl?: string }> = [];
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
          sourceUrl: raw.sourceUrl
        });
        const source = normalizedSource(input.sourceUrl);
        const created = await client.query(
          `INSERT INTO knowledge_items
            (owner_id, title, body, type, content_format, source_url, normalized_url, source_domain,
             content_hash, embedding, capture_status, index_status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::vector, 'captured', 'indexed')
           RETURNING id`,
          [user.id, input.title, input.body, input.type, input.contentFormat,
           source.sourceUrl, source.normalizedUrl, source.sourceDomain,
           contentHash(input.title, input.body, input.sourceUrl),
           `[${createLocalEmbedding(`${input.title}\n${input.body}`).join(',')}]`]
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
