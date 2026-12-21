CREATE TABLE agent_memories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 8000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX agent_memories_owner_updated_idx ON agent_memories(owner_id, updated_at DESC, id DESC);
CREATE TRIGGER agent_memories_set_updated_at BEFORE UPDATE ON agent_memories
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
