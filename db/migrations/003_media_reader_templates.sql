ALTER TABLE knowledge_items
  ADD COLUMN IF NOT EXISTS capture_method text NOT NULL DEFAULT 'web',
  ADD COLUMN IF NOT EXISTS source_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS source_snapshot text,
  ADD COLUMN IF NOT EXISTS source_snapshot_hash text,
  ADD COLUMN IF NOT EXISTS source_snapshot_fetched_at timestamptz,
  ADD COLUMN IF NOT EXISTS source_snapshot_version integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reader_status text NOT NULL DEFAULT 'unread',
  ADD COLUMN IF NOT EXISTS read_progress numeric(5, 4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS read_at timestamptz,
  ADD COLUMN IF NOT EXISTS remind_at timestamptz,
  ADD COLUMN IF NOT EXISTS reader_settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS last_link_check_at timestamptz,
  ADD COLUMN IF NOT EXISTS link_status text NOT NULL DEFAULT 'unknown';

ALTER TABLE knowledge_items
  DROP CONSTRAINT IF EXISTS knowledge_items_reader_status_check,
  ADD CONSTRAINT knowledge_items_reader_status_check
    CHECK (reader_status IN ('unread', 'reading', 'read', 'snoozed')),
  DROP CONSTRAINT IF EXISTS knowledge_items_read_progress_check,
  ADD CONSTRAINT knowledge_items_read_progress_check
    CHECK (read_progress >= 0 AND read_progress <= 1),
  DROP CONSTRAINT IF EXISTS knowledge_items_link_status_check,
  ADD CONSTRAINT knowledge_items_link_status_check
    CHECK (link_status IN ('unknown', 'active', 'changed', 'missing', 'blocked', 'error'));

CREATE INDEX IF NOT EXISTS knowledge_items_reader_queue_idx
  ON knowledge_items(owner_id, reader_status, remind_at, updated_at DESC)
  WHERE deleted_at IS NULL AND status <> 'archived';

CREATE TABLE IF NOT EXISTS item_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES knowledge_items(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version integer NOT NULL,
  content text NOT NULL,
  content_hash text NOT NULL,
  source_url text,
  content_type text NOT NULL DEFAULT 'text/html',
  captured_at timestamptz NOT NULL DEFAULT now(),
  change_status text NOT NULL DEFAULT 'initial'
    CHECK (change_status IN ('initial', 'unchanged', 'changed', 'manual')),
  UNIQUE (item_id, version)
);

CREATE INDEX IF NOT EXISTS item_snapshots_owner_item_idx
  ON item_snapshots(owner_id, item_id, version DESC);

CREATE TABLE IF NOT EXISTS site_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  domain_pattern text NOT NULL,
  rules jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, domain_pattern)
);

CREATE INDEX IF NOT EXISTS site_templates_owner_enabled_idx
  ON site_templates(owner_id, enabled, domain_pattern);

DROP TRIGGER IF EXISTS site_templates_set_updated_at ON site_templates;
CREATE TRIGGER site_templates_set_updated_at
  BEFORE UPDATE ON site_templates
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
