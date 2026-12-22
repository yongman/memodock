import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { pool } from './db.js';
import { EMBEDDING_DIMENSIONS, evidenceIdentifier, normalizeSearchText, vectorLiteral } from './embedding.js';
import { AppError } from './errors.js';
import { contentHash as mediaContentHash } from './media.js';
import { getPrivacyPolicy, normalizePrivacyClass, type PrivacyClass, type PrivacyPolicy } from './privacy.js';
import { createEmbeddingForProvider } from './providers.js';

export const noteBodyLimit = 1_000_000;
// A supplementary code point can occupy two six-byte JSON escapes. Allow room for metadata and RPC framing.
export const noteRequestByteLimit = 12 * noteBodyLimit + 64 * 1024;

const itemFields = z.object({
  title: z.string().trim().max(240),
  body: z.string().max(noteBodyLimit),
  type: z.enum(['note', 'link', 'clip', 'image', 'file']),
  contentFormat: z.enum(['plain', 'markdown', 'code']),
  sourceUrl: z.string().url().max(2_048).optional(),
  privacyClass: z.enum(['standard', 'sensitive', 'local_only']).optional(),
  sourceTitle: z.string().trim().max(500).optional(),
  sourceAuthor: z.string().trim().max(500).optional(),
  sourcePublishedAt: z.string().datetime().optional(),
  sourceMetadata: z.record(z.string(), z.string()),
  captureMethod: z.string().trim().min(1).max(80),
  capture: z.object({
    author: z.string().optional(),
    published_at: z.string().nullish(),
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

// Creation defaults would overwrite omitted fields when parsing partial updates.
export const itemSchema = itemFields.extend({
  title: itemFields.shape.title.default(''),
  type: itemFields.shape.type.default('note'),
  contentFormat: itemFields.shape.contentFormat.default('plain'),
  sourceMetadata: itemFields.shape.sourceMetadata.default({}),
  captureMethod: itemFields.shape.captureMethod.default('web')
});

export const itemPatchSchema = itemFields.partial().extend({
  status: z.enum(['inbox', 'archived']).optional(),
  isFavorite: z.boolean().optional()
});

export const listQuerySchema = z.object({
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

export function normalizedSource(sourceUrl?: string) {
  if (!sourceUrl) return { sourceUrl: null, normalizedUrl: null, sourceDomain: null };
  const parsed = new URL(sourceUrl);
  parsed.hash = '';
  return {
    sourceUrl,
    normalizedUrl: parsed.toString(),
    sourceDomain: parsed.hostname.toLowerCase()
  };
}

export function contentHash(title: string, body: string, sourceUrl?: string) {
  return createHash('sha256').update(`${title}\n${body}\n${sourceUrl ?? ''}`).digest('hex');
}

export async function itemById(ownerId: string, itemId: string, includeDeleted = false) {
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

export async function requireItem(ownerId: string, itemId: string, expectedType?: 'note') {
  const item = await itemById(ownerId, itemId);
  if (!item || (expectedType && item.type !== expectedType)) throw new AppError('item_not_found', 'Content was not found', 404);
  return item;
}

export type SearchInput = z.infer<typeof listQuerySchema>;

// Share the pattern between the SQL filter and excerpt selection. The first
// capture is the boundary before the passage. Keep JS and PostgreSQL syntax.
const actionLabel = String.raw`(?:关键决策|决策|决定|待办事项|待办|行动项|下一步|decisions?|tasks?|todos?|action items?)[ \t]*[:：]`;
const recordedDecision = String.raw`(?:(?:我们|我|团队|会议|大家)(?:已经|已|一致|最终)?决定(?:了)?|(?:i|we|the team) (?:have )?decided to )`;
const taskPattern = new RegExp(
  String.raw`(^|[\r\n。！？!?；;])[ \t]*(?:[-*+] +|[0-9]+[.)] +)?` +
  String.raw`(?:${actionLabel}|${recordedDecision}|\[ \][ \t]+)[ \t]*[^\s。！？!?；;.,，:：]`, 'i'
);
const architecturePattern = /(^|[^a-z0-9_])(?:architecture|tech stack|technology choices?)(?![a-z0-9_])|架构|技术选型|技术栈/i;

export function starterTopicPattern(query: string) {
  switch (query) {
    case '我最近记录了哪些关键决策或待办？':
    case 'What decisions or tasks have I recorded recently?':
      return taskPattern;
    case '帮我总结关于架构或技术选型的笔记':
    case 'Summarize my notes on architecture and technology choices.':
      return architecturePattern;
  }
}

// Q&A passes its required terms even when there are no identifiers to check.
// Library searches omit this argument and can include vector-only matches.
export async function findItems(ownerId: string, input: SearchInput, requiredTerms?: string[]) {
  const params: unknown[] = [ownerId];
  const conditions = ['i.owner_id = $1'];
  const query = normalizeSearchText(input.q ?? '');
  const evidence = requiredTerms !== undefined;
  const topic = evidence && starterTopicPattern(query);
  if (evidence && !query && !requiredTerms.length) return [];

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

  if (topic) {
    params.push(topic.source);
    conditions.push(`(i.title ~* $${params.length} OR i.body ~* $${params.length})`);
  } else if (requiredTerms?.length) {
    const text = `lower(i.title || ' ' || i.body)`;
    const identifiers = requiredTerms.filter(term => evidenceIdentifier.test(term));
    for (const term of requiredTerms) {
      params.push(term);
      conditions.push(`strpos(${text}, $${params.length}) > 0`);
    }
    if (identifiers.length) {
      // Check whole tokens after the cheap substring filters. Han characters can
      // border identifiers directly, so SQL word boundaries would miss 订单1234.
      params.push(evidenceIdentifier.source, identifiers);
      conditions.push(`ARRAY(
        SELECT token[1] FROM regexp_matches(${text}, $${params.length - 1}, 'g') AS token
      ) @> $${params.length}::text[]`);
    }
  }

  let score = '0::float8';
  let passageWords = '';
  if (query && !topic) {
    params.push(query);
    const queryIndex = params.length;
    params.push(vectorLiteral(query));
    const vectorIndex = params.length;
    // Questions are literal text. Reserve search operators and wildcard
    // syntax for the library search UI.
    const textQuery = evidence
      ? `plainto_tsquery('simple', $${queryIndex})`
      : `websearch_to_tsquery('simple', $${queryIndex})`;
    const literalIndex = evidence ? params.push(query.replace(/[\\%_]/g, '\\$&')) : queryIndex;
    const pattern = `'%' || $${literalIndex} || '%'`;
    // A local hash can rank matches, but collisions alone must never authorize
    // sending a note to the model. English stemming also removes question words.
    const additionalMatch = evidence
      ? `to_tsvector('english', i.title || ' ' || i.body) @@ plainto_tsquery('english', $${queryIndex})`
      : `(i.embedding IS NOT NULL AND (i.embedding <=> $${vectorIndex}::vector) < 0.85)`;
    // Strip whole identifiers before stemming so C# cannot anchor a passage
    // on a standalone C. Keep words that also occur outside an identifier.
    const passageQuery = requiredTerms?.length
      ? query.replace(new RegExp(evidenceIdentifier.source, 'gi'), token =>
          requiredTerms.includes(token.toLowerCase()) ? ' ' : token)
      : query;
    if (evidence && /[a-z]/i.test(passageQuery)) {
      const passageQueryIndex = passageQuery === query ? queryIndex : params.push(passageQuery);
      // The simple index preserves unstemmed forms. Check each distinct body
      // word once, since a title can supply other parts of the English query.
      passageWords = `CASE WHEN length(i.body) > 120 THEN ARRAY(
        SELECT word FROM unnest(tsvector_to_array(to_tsvector('simple', i.body))) AS word
        WHERE word ~ '[a-z]'
          AND tsvector_to_array(to_tsvector('english', word))
              && tsvector_to_array(to_tsvector('english', $${passageQueryIndex}))
      ) END AS "matchedWords",`;
    }
    conditions.push(`(
      to_tsvector('simple', coalesce(i.title, '') || ' ' || coalesce(i.body, ''))
        @@ ${textQuery}
      OR i.title ILIKE ${pattern}
      OR i.body ILIKE ${pattern}
      OR EXISTS (SELECT 1 FROM highlights hq WHERE hq.item_id = i.id AND hq.quote ILIKE ${pattern})
      OR EXISTS (SELECT 1 FROM attachments aq WHERE aq.item_id = i.id AND aq.extracted_text ILIKE ${pattern})
      OR ${additionalMatch}
    )`);
    score = `(
      ts_rank_cd(
        to_tsvector('simple', coalesce(i.title, '') || ' ' || coalesce(i.body, '')),
        ${textQuery}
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
            ${passageWords}
            COALESCE(NULLIF(substring(i.body from 1 for 360), ''), '没有正文') AS snippet,
            COALESCE((SELECT json_agg(json_build_object('id', t.id, 'name', t.name) ORDER BY t.name)
                      FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = i.id), '[]') AS tags,
            COALESCE((SELECT json_agg(json_build_object('id', c.id, 'name', c.name) ORDER BY c.name)
                      FROM collection_items ci JOIN collections c ON c.id = ci.collection_id WHERE ci.item_id = i.id), '[]') AS collections
     FROM knowledge_items i
     WHERE ${conditions.join(' AND ')}
     ORDER BY ${query ? 'score DESC, ' : ''}i.updated_at DESC, i.id DESC
     LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
    params
  );
  return result.rows;
}

export async function createSyncEvent(client: import('pg').PoolClient, ownerId: string, entityType: string, entityId: string | null, operation: string, payload: unknown) {
  await client.query(
    `INSERT INTO sync_events (owner_id, client_event_id, entity_type, entity_id, operation, payload, status, processed_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'processed', now())
     ON CONFLICT (owner_id, client_event_id) DO NOTHING`,
    [ownerId, randomUUID(), entityType, entityId, operation, JSON.stringify(payload)]
  );
}

export async function embeddingForItem(
  ownerId: string, title: string, body: string, privacyClass: PrivacyClass, policy?: PrivacyPolicy
) {
  const result = await createEmbeddingForProvider(ownerId, `${title}\n${body}`, privacyClass, policy);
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

export async function createItem(ownerId: string, input: z.infer<typeof itemSchema>, idempotencyKey?: string) {
  const policy = await getPrivacyPolicy(ownerId);
  const privacyClass = normalizePrivacyClass(input.privacyClass, policy.defaultPrivacyClass);
  if (idempotencyKey) {
    const existing = await pool.query<{ response: { item: { id: string } } }>(
      `SELECT response FROM idempotency_keys WHERE owner_id = $1 AND key = $2 AND expires_at > now()`,
      [ownerId, idempotencyKey]
    );
    if (existing.rows[0]) return { status: 200, response: existing.rows[0].response };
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
  const embedding = await embeddingForItem(ownerId, input.title, input.body, privacyClass, policy);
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
        ownerId, input.title, input.body, input.type, input.contentFormat,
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
      [created.id, ownerId, input.title, input.body]
    );
    if (capture?.snapshot_html) {
      const snapshotHash = mediaContentHash(capture.snapshot_html);
      await client.query(
        `INSERT INTO item_snapshots
           (item_id, owner_id, version, content, content_hash, source_url, content_type, change_status)
         VALUES ($1, $2, 1, $3, $4, $5, $6, 'initial')`,
        [created.id, ownerId, capture.snapshot_html, snapshotHash, input.sourceUrl ?? null, capture.content_type ?? 'text/html']
      );
      await client.query(
        `UPDATE knowledge_items
         SET source_snapshot = $1, source_snapshot_hash = $2,
             source_snapshot_fetched_at = now(), source_snapshot_version = 1
         WHERE id = $3 AND owner_id = $4`,
        [capture.snapshot_html, snapshotHash, created.id, ownerId]
      );
    }
    await createSyncEvent(client, ownerId, 'item', created.id, 'create', created);
    const response = { item: created };
    if (idempotencyKey) {
      await client.query(
        `INSERT INTO idempotency_keys (owner_id, key, response)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (owner_id, key) DO NOTHING`,
        [ownerId, idempotencyKey, JSON.stringify(response)]
      );
    }
    await client.query('COMMIT');
    return { status: 201, response };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

type ItemPatch = z.infer<typeof itemPatchSchema>;

export async function updateItem(ownerId: string, itemId: string, input: ItemPatch, expectedType?: 'note') {
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await tryUpdateItem(ownerId, itemId, input, expectedType);
    if (result) return result;
  }
  throw new AppError('item_conflict', 'This item changed during the update. Reload it and retry.', 409);
}

async function tryUpdateItem(ownerId: string, itemId: string, input: ItemPatch, expectedType?: 'note') {
  // Use the PostgreSQL row version to detect intervening edits without holding a lock during embedding.
  const snapshot = await pool.query(
    `SELECT xmin::text AS version, title, body, content_format AS "contentFormat",
            source_url AS "sourceUrl", privacy_class AS "privacyClass", source_title AS "sourceTitle",
            source_author AS "sourceAuthor", source_published_at AS "sourcePublishedAt",
            source_metadata AS "sourceMetadata", capture_method AS "captureMethod",
            status, is_favorite AS "isFavorite"
     FROM knowledge_items WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL
       AND ($3::text IS NULL OR type = $3)`,
    [itemId, ownerId, expectedType]
  );
  const current = snapshot.rows[0];
  if (!current) throw new AppError('item_not_found', 'Content was not found', 404);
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
  const embedding = await embeddingForItem(ownerId, nextTitle, nextBody, nextPrivacyClass);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `UPDATE knowledge_items
       SET title = $1, body = $2, content_format = $3, source_url = $4, normalized_url = $5,
           source_domain = $6, source_title = $7, source_author = $8,
           source_published_at = $9, source_metadata = $10::jsonb, capture_method = $11,
           content_hash = $12, embedding = $13::vector,
           embedding_model = $14, embedding_version = $15, embedding_dimensions = $16,
           privacy_class = $17, status = $18, is_favorite = $19,
           index_status = 'indexed', index_error = NULL
       WHERE id = $20 AND owner_id = $21 AND deleted_at IS NULL AND xmin = $22::xid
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
        itemId, ownerId, current.version
      ]
    );
    if (!result.rows[0]) {
      await client.query('ROLLBACK');
      return null;
    }
    if (changedContent) {
      const latest = await client.query<{ revisionNumber: number }>(
        `SELECT COALESCE(MAX(revision_number), 0) + 1 AS "revisionNumber"
         FROM item_revisions WHERE item_id = $1 AND owner_id = $2`,
        [itemId, ownerId]
      );
      await client.query(
        `INSERT INTO item_revisions (item_id, owner_id, title, body, revision_number)
         VALUES ($1, $2, $3, $4, $5)`,
        [itemId, ownerId, nextTitle, nextBody, latest.rows[0].revisionNumber]
      );
    }
    await createSyncEvent(client, ownerId, 'item', itemId, 'update', result.rows[0]);
    await client.query('COMMIT');
    return { item: result.rows[0] };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function deleteItem(ownerId: string, itemId: string, expectedType?: 'note') {
  await requireItem(ownerId, itemId, expectedType);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const deleted = await client.query(
      `UPDATE knowledge_items SET status = 'deleted', deleted_at = now(), index_status = 'removed'
       WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
      [itemId, ownerId]
    );
    if (!deleted.rowCount) throw new AppError('item_not_found', 'Content was not found', 404);
    await client.query('DELETE FROM document_chunks WHERE item_id = $1 AND owner_id = $2', [itemId, ownerId]);
    await client.query('DELETE FROM attachments WHERE item_id = $1 AND owner_id = $2', [itemId, ownerId]);
    await client.query('DELETE FROM item_tags WHERE item_id = $1', [itemId]);
    await client.query('DELETE FROM collection_items WHERE item_id = $1', [itemId]);
    await createSyncEvent(client, ownerId, 'item', itemId, 'delete', { id: itemId });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
