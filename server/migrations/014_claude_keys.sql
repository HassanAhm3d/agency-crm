-- Personal keys that let a person's own Claude work in the CRM (POST /mcp).
-- A key acts as its person, with their role in that account at the moment of
-- each call: switching someone off, suspending the account, or the key's
-- expiry ends it at once. Only the sha256 of a key is stored.
CREATE TABLE claude_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  key_hash text NOT NULL UNIQUE,
  hint text NOT NULL,                           -- last 4 characters, for recognising it
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX claude_keys_person ON claude_keys (tenant_id, user_id) WHERE revoked_at IS NULL;

-- Platform only, like the other login tables: the app's own role cannot see them.
GRANT SELECT, INSERT, UPDATE ON claude_keys TO crm_platform;
