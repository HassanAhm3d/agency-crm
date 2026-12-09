-- What we know about a client's business, and what we have with them: meetings,
-- contracts, and the automations and AI agents we run for them. Those last are
-- client_agents; the CRM's own four agents are the agent_* tables.

ALTER TABLE contacts
  ADD COLUMN company text,
  ADD COLUMN website text CHECK (website ~ '^https?://[^\s]+$'),
  ADD COLUMN socials text[] NOT NULL DEFAULT '{}' CHECK (array_position(socials, NULL) IS NULL AND array_position(socials, '') IS NULL AND array_to_string(socials, E'\n') ~ '^(https?://[^\s]+(\n|$))*$'),
  ADD COLUMN budget text,
  ADD COLUMN billing_note text,
  ADD COLUMN services text[] NOT NULL DEFAULT '{}' CHECK (array_position(services, NULL) IS NULL); -- the list is server/services.ts
CREATE TABLE meetings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  contact_id uuid NOT NULL,
  title text NOT NULL,
  starts_at timestamptz,                        -- null = no date yet. Upcoming or past follows from this.
  place text,                                   -- an address or a video link
  who text,
  notes text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, user_id)
);
CREATE INDEX meetings_contact ON meetings (tenant_id, contact_id, starts_at);
CREATE TABLE contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  contact_id uuid NOT NULL,
  title text NOT NULL,
  value_cents bigint NOT NULL DEFAULT 0 CHECK (value_cents BETWEEN 0 AND 100000000000),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','signed','done')),
  signed_on date,
  url text CHECK (url ~ '^https?://[^\s]+$'),
  note text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (signed_on IS NULL OR status IN ('signed','done')),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, user_id)
);
CREATE INDEX contracts_contact ON contracts (tenant_id, contact_id);
CREATE TABLE client_agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  contact_id uuid NOT NULL,
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'automation' CHECK (kind IN ('automation','workflow','agent')),
  task text,                                    -- what it does
  stage text NOT NULL DEFAULT 'planned' CHECK (stage IN ('live','building','planned')),
  state text NOT NULL DEFAULT 'unknown' CHECK (state IN ('running','idle','error','unknown')),
  last_run_at timestamptz,
  last_error text,
  url text CHECK (url ~ '^https?://[^\s]+$'),
  notes text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, user_id)
);
CREATE INDEX client_agents_contact ON client_agents (tenant_id, contact_id);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['meetings','contracts','client_agents'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_only ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON meetings, contracts, client_agents TO crm_app;
ALTER TABLE activities DROP CONSTRAINT activities_kind_check,
  ADD CONSTRAINT activities_kind_check CHECK (kind IN ('created','inquiry','note','call','text','email','visit','stage','task','assigned','consent','merged','edited','agent','work','meeting','contract','client_agent'));

-- Clients we already do work for have those services.
UPDATE contacts c SET services = s.list FROM (
  SELECT w.tenant_id, w.contact_id, array_agg(DISTINCT v.name) AS list
  FROM work_items w JOIN unnest(ARRAY['Website','AI agent','Automation','Ads','Video','Branding','Marketing','Other']) v (name) ON lower(v.name) = lower(btrim(w.service))
  GROUP BY 1, 2) s WHERE c.tenant_id = s.tenant_id AND c.id = s.contact_id;
