import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { answerWithEvidence, createConversation, lineDiff } from './ai.js';
import { config } from './config.js';
import { pool } from './db.js';
import { EMBEDDING_DIMENSIONS, normalizeSearchText, vectorLiteral } from './embedding.js';
import { AppError } from './errors.js';
import { createSession, destroySession, hashPassword, requireSessionUser, requireUser, verifyPassword } from './auth.js';
import { encryptSecret } from './secrets.js';
import { getPrivacyPolicy, normalizePrivacyClass, type PrivacyClass } from './privacy.js';
import { createEmbeddingForProvider, getProviderConfig, providerFingerprint } from './providers.js';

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
            i.privacy_class AS "privacyClass",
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

  app.get('/api/v1/items/:itemId', async (request) => {
    const user = await requireUser(request, 'items:read');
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

    const source = normalizedSource(input.sourceUrl);
    const embedding = await embeddingForItem(user.id, input.title, input.body);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const itemResult = await client.query(
        `INSERT INTO knowledge_items
          (owner_id, title, body, type, content_format, source_url, normalized_url, source_domain,
           content_hash, embedding, embedding_model, embedding_version, embedding_dimensions,
           privacy_class, capture_status, index_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::vector, $11, $12, $13, $14, 'captured', 'indexed')
         RETURNING id, title, body, type, content_format AS "contentFormat",
                   source_url AS "sourceUrl", source_domain AS "sourceDomain",
                   privacy_class AS "privacyClass", status,
                   is_favorite AS "isFavorite", capture_status AS "captureStatus",
                   index_status AS "indexStatus", created_at AS "createdAt", updated_at AS "updatedAt"`,
        [
          user.id, input.title, input.body, input.type, input.contentFormat,
          source.sourceUrl, source.normalizedUrl, source.sourceDomain,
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
    const source = normalizedSource(nextSourceUrl ?? undefined);
    const changedContent = nextTitle !== current.title || nextBody !== current.body || nextFormat !== current.contentFormat;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const embedding = await embeddingForItem(user.id, nextTitle, nextBody);
      const result = await client.query(
        `UPDATE knowledge_items
         SET title = $1, body = $2, content_format = $3, source_url = $4, normalized_url = $5,
             source_domain = $6, content_hash = $7, embedding = $8::vector,
             embedding_model = $9, embedding_version = $10, embedding_dimensions = $11,
             privacy_class = $12, status = $13, is_favorite = $14,
             index_status = 'indexed', index_error = NULL
         WHERE id = $15 AND owner_id = $16 AND deleted_at IS NULL
         RETURNING id, title, body, type, content_format AS "contentFormat",
                   source_url AS "sourceUrl", source_domain AS "sourceDomain",
                   privacy_class AS "privacyClass", status,
                   is_favorite AS "isFavorite", capture_status AS "captureStatus",
                   index_status AS "indexStatus", created_at AS "createdAt", updated_at AS "updatedAt"`,
        [
          nextTitle, nextBody, nextFormat, source.sourceUrl, source.normalizedUrl, source.sourceDomain,
          contentHash(nextTitle, nextBody, nextSourceUrl ?? undefined),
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
        input.apiKey ? encryptSecret(input.apiKey) : '', input.isDefault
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
                 content_hash, embedding, embedding_model, embedding_version, embedding_dimensions,
                 privacy_class, capture_status, index_status)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::vector, $11, $12, $13, $14, 'captured', 'indexed')
               RETURNING id`,
              [user.id, itemInput.title, itemInput.body, itemInput.type, itemInput.contentFormat,
               source.sourceUrl, source.normalizedUrl, source.sourceDomain,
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
