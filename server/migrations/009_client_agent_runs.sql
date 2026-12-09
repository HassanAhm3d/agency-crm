-- The agents we run for clients report each run here, with their own key, so
-- the CRM can show them working. And the end-of-day email to the owners, one
-- per account per day, recorded before it is sent.

-- A reporting key per client agent. Only its sha256 and a short visible start
-- are kept; the key itself is shown once. The key also names its account, so
-- it is looked up inside that account, under row-level security.
ALTER TABLE client_agents
  ADD COLUMN report_key_hash text,
  ADD COLUMN report_key_prefix text,
  ADD COLUMN report_key_created_at timestamptz,
  ADD CONSTRAINT client_agents_report_key CHECK ((report_key_hash IS NULL) = (report_key_prefix IS NULL) AND (report_key_hash IS NULL) = (report_key_created_at IS NULL));
CREATE UNIQUE INDEX client_agents_report_key_hash ON client_agents (report_key_hash) WHERE report_key_hash IS NOT NULL;

CREATE TABLE client_agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  client_agent_id uuid NOT NULL,
  external_id text CHECK (length(external_id) BETWEEN 1 AND 100), -- the caller's run id, so it can update the same run
  status text NOT NULL CHECK (status IN ('running','done','failed')),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  detail text CHECK (length(detail) <= 2000),
  error text CHECK (length(error) <= 1000),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, client_agent_id, external_id),
  CHECK ((status = 'running') = (finished_at IS NULL)),
  FOREIGN KEY (tenant_id, client_agent_id) REFERENCES client_agents (tenant_id, id) ON DELETE CASCADE -- removing an agent removes its history
);
CREATE INDEX client_agent_runs_recent ON client_agent_runs (tenant_id, client_agent_id, started_at DESC, id);
CREATE INDEX client_agent_runs_open ON client_agent_runs (tenant_id, client_agent_id) WHERE status = 'running';

CREATE TABLE daily_reviews (
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  day date NOT NULL,                            -- the account's own date
  status text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending','sent','failed')),
  tries integer NOT NULL DEFAULT 1 CHECK (tries BETWEEN 1 AND 3),
  recipients integer NOT NULL DEFAULT 0,        -- how many, never who
  error text,                                   -- in plain words, no addresses
  last_try_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  PRIMARY KEY (tenant_id, day)
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['client_agent_runs','daily_reviews'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_only ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON client_agent_runs TO crm_app; -- DELETE for erasure
GRANT SELECT, INSERT, UPDATE ON daily_reviews TO crm_app;
