ALTER TABLE provider_settings
  DROP CONSTRAINT IF EXISTS provider_settings_provider_check;

ALTER TABLE provider_settings
  ADD CONSTRAINT provider_settings_provider_check
  CHECK (provider IN ('openai-compatible', 'anthropic', 'ollama', 'custom', 'none'));

ALTER TABLE provider_settings
  ADD COLUMN IF NOT EXISTS embedding_model text,
  ADD COLUMN IF NOT EXISTS embedding_version text NOT NULL DEFAULT '1',
  ADD COLUMN IF NOT EXISTS embedding_dimensions integer NOT NULL DEFAULT 1536,
  ADD COLUMN IF NOT EXISTS reranker_model text,
  ADD COLUMN IF NOT EXISTS ocr_model text,
  ADD COLUMN IF NOT EXISTS transcribe_model text;

ALTER TABLE knowledge_items
  ADD COLUMN IF NOT EXISTS privacy_class text NOT NULL DEFAULT 'standard'
    CHECK (privacy_class IN ('standard', 'sensitive', 'local_only')),
  ADD COLUMN IF NOT EXISTS embedding_model text NOT NULL DEFAULT 'local-hash',
  ADD COLUMN IF NOT EXISTS embedding_version text NOT NULL DEFAULT '1',
  ADD COLUMN IF NOT EXISTS embedding_dimensions integer NOT NULL DEFAULT 1536;

ALTER TABLE document_chunks
  ADD COLUMN IF NOT EXISTS embedding_model text NOT NULL DEFAULT 'local-hash',
  ADD COLUMN IF NOT EXISTS embedding_version text NOT NULL DEFAULT '1',
  ADD COLUMN IF NOT EXISTS embedding_dimensions integer NOT NULL DEFAULT 1536;

ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS processing_metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS privacy_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  cloud_allowed boolean NOT NULL DEFAULT true,
  local_first boolean NOT NULL DEFAULT true,
  cloud_content_scope text NOT NULL DEFAULT 'standard_only'
    CHECK (cloud_content_scope IN ('all', 'standard_only')),
  default_privacy_class text NOT NULL DEFAULT 'standard'
    CHECK (default_privacy_class IN ('standard', 'sensitive', 'local_only')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  token_prefix text NOT NULL,
  scopes text[] NOT NULL DEFAULT ARRAY['items:read', 'items:write', 'search:read', 'sync:read', 'sync:write'],
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS api_tokens_owner_idx ON api_tokens(owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES knowledge_items(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  token_prefix text NOT NULL,
  access_scope text NOT NULL DEFAULT 'single_item' CHECK (access_scope = 'single_item'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  UNIQUE (owner_id, item_id)
);
CREATE INDEX IF NOT EXISTS public_shares_active_idx
  ON public_shares(token_hash) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS item_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES knowledge_items(id) ON DELETE CASCADE,
  grantee_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission text NOT NULL DEFAULT 'read' CHECK (permission IN ('read', 'write')),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE (item_id, grantee_user_id)
);
CREATE INDEX IF NOT EXISTS item_shares_grantee_idx
  ON item_shares(grantee_user_id, created_at DESC) WHERE revoked_at IS NULL;

DROP TRIGGER IF EXISTS privacy_policies_set_updated_at ON privacy_policies;
CREATE TRIGGER privacy_policies_set_updated_at
  BEFORE UPDATE ON privacy_policies FOR EACH ROW EXECUTE FUNCTION set_updated_at();
