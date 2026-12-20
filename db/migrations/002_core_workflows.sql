ALTER TABLE knowledge_items
  ADD COLUMN IF NOT EXISTS is_favorite boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS content_format text NOT NULL DEFAULT 'plain'
    CHECK (content_format IN ('plain', 'markdown', 'code'));

ALTER TABLE attachments
  ADD COLUMN IF NOT EXISTS data bytea;

CREATE INDEX IF NOT EXISTS knowledge_items_owner_favorite_idx
  ON knowledge_items(owner_id, updated_at DESC)
  WHERE deleted_at IS NULL AND is_favorite = true;

CREATE INDEX IF NOT EXISTS knowledge_items_embedding_idx
  ON knowledge_items USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS item_revisions_item_created_idx
  ON item_revisions(item_id, created_at DESC);

CREATE INDEX IF NOT EXISTS sync_events_owner_created_idx
  ON sync_events(owner_id, created_at);

CREATE TABLE IF NOT EXISTS ai_writeback_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES knowledge_items(id) ON DELETE CASCADE,
  base_revision integer NOT NULL,
  proposed_title text NOT NULL,
  proposed_body text NOT NULL,
  diff jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 minutes'),
  committed_at timestamptz
);

CREATE INDEX IF NOT EXISTS ai_writeback_drafts_owner_idx
  ON ai_writeback_drafts(owner_id, created_at DESC);
