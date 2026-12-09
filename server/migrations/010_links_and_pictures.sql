-- A client's links (Drive, Figma, Canva, a repo, their live site...), and
-- pictures of the websites we know about: the client's own website and any
-- link on their work. Pictures are taken by a separate service and are kept per
-- account, one per address and view.

CREATE TABLE client_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  contact_id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  url text NOT NULL CHECK (url ~ '^https?://[^\s]+$' AND length(url) <= 500),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, user_id)
);
CREATE INDEX client_links_contact ON client_links (tenant_id, contact_id);

CREATE TABLE site_pictures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  url text NOT NULL CHECK (url ~ '^https?://[^\s]+$' AND length(url) <= 500),
  view text NOT NULL CHECK (view IN ('wide','phone')),
  image bytea CHECK (octet_length(image) <= 3000000),
  taken_at timestamptz,                         -- when the image was taken
  error text CHECK (length(error) <= 300),      -- the last try's problem, in plain words
  tries integer NOT NULL DEFAULT 0,             -- failures in a row
  wanted_at timestamptz DEFAULT now(),          -- waiting to be taken (again); null = nothing to do
  tried_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, url, view)
);
CREATE INDEX site_pictures_wanted ON site_pictures (tenant_id, wanted_at) WHERE wanted_at IS NOT NULL;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['client_links','site_pictures'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_only ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON client_links, site_pictures TO crm_app;
ALTER TABLE activities DROP CONSTRAINT activities_kind_check,
  ADD CONSTRAINT activities_kind_check CHECK (kind IN ('created','inquiry','note','call','text','email','visit','stage','task','assigned','consent','merged','edited','agent','work','meeting','contract','client_agent','link'));
