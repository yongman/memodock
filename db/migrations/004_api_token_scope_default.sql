ALTER TABLE api_tokens
  ALTER COLUMN scopes SET DEFAULT ARRAY['items:read', 'items:write', 'search:read', 'sync:read', 'sync:write'];
