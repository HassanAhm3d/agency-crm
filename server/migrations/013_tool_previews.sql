-- Tool previews: a client's Figma files, Google Drive folders and GitHub repos,
-- read-only, on their page. The links come from what is already stored for the
-- client (client_links, work_items, contacts.website).
--
-- connections: one key per account and tool. secret_sealed is encrypted by the
-- app (AES-256-GCM, see server/connectors/store.ts) and is never sent to a
-- browser, written to a log, or put in a download.
-- tool_previews: what the job last read about one link (derived data, like
-- site_pictures: never downloaded, read again any time).

CREATE TABLE connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('figma','github','drive')),
  secret_sealed text NOT NULL CHECK (secret_sealed ~ '^v1\.[A-Za-z0-9_-]+$' AND length(secret_sealed) <= 20000),
  label text CHECK (length(label) <= 200),     -- whose key: the Figma/GitHub user, or the Drive service account's email
  created_by uuid,                              -- null = AI Advanced Gen (the command line)
  created_at timestamptz NOT NULL DEFAULT now(),
  last_ok_at timestamptz,
  last_error text CHECK (length(last_error) <= 300), -- set when the key stops working; the job leaves the tool alone until a new key
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, kind),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, user_id)
);

CREATE TABLE tool_previews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  url text NOT NULL CHECK (url ~ '^https://[^\s]+$' AND length(url) <= 500), -- the link as we rebuild it from its ids
  source text NOT NULL CHECK (source IN ('figma','drive','github')),
  title text CHECK (length(title) <= 300),
  updated_at_remote timestamptz,
  summary text CHECK (length(summary) <= 500),
  entries jsonb CHECK (entries IS NULL OR (jsonb_typeof(entries) = 'array' AND jsonb_array_length(entries) <= 20)),
  image bytea CHECK (octet_length(image) <= 1000000),
  image_type text CHECK (image_type IN ('image/png','image/jpeg')),
  fetched_at timestamptz,                       -- the last time it was read without a problem
  error text CHECK (length(error) <= 300),      -- the last problem, in plain words
  tries integer NOT NULL DEFAULT 0,             -- failures in a row
  wanted_at timestamptz DEFAULT now(),          -- waiting to be read (again); null = nothing to do
  tried_at timestamptz,
  CHECK ((image IS NULL) = (image_type IS NULL)),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, url)
);
CREATE INDEX tool_previews_wanted ON tool_previews (tenant_id, wanted_at) WHERE wanted_at IS NOT NULL;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['connections','tool_previews'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_only ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON connections, tool_previews TO crm_app;
