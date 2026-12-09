-- The four agents: what they were asked to do (which is also the job queue),
-- every step they really took, and what waits for a person.

CREATE TABLE agent_settings (
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  agent text NOT NULL CHECK (agent IN ('lead','reply','followup','manager')),
  enabled boolean NOT NULL DEFAULT true,
  checked_on date,                              -- the last day its once-a-day check ran, dealership time
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, agent),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES memberships (tenant_id, user_id)
);
CREATE TABLE agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  agent text NOT NULL CHECK (agent IN ('lead','reply','followup','manager')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','waiting','done','failed','skipped')),
  trigger text NOT NULL CHECK (trigger IN ('new_inquiry','handoff','person','daily_check','morning')),
  practice boolean NOT NULL DEFAULT false,      -- a fixed stand-in wrote the answers, no AI
  contact_id uuid,
  deal_id uuid,
  parent_run_id uuid,                           -- who handed it over
  started_by uuid,
  dedupe_key text,                              -- the same event never makes two jobs
  covers text[] NOT NULL DEFAULT '{}',          -- inquiries the lead agent has dealt with
  run_after timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  lease text,                                   -- whoever holds this may write; it runs out if they crash
  lease_until timestamptz,
  summary text,                                 -- what it did. [[id]] stands for a customer's name, so erasing them works
  reason text,                                  -- why
  error text,                                   -- what went wrong, in plain words
  model text,
  tokens_in bigint NOT NULL DEFAULT 0,
  tokens_out bigint NOT NULL DEFAULT 0,
  cost_micros bigint NOT NULL DEFAULT 0 CHECK (cost_micros >= 0), -- millionths of a US dollar
  created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', clock_timestamp()),
  started_at timestamptz,
  finished_at timestamptz,                      -- when the agent stopped working, not when a person decided
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, dedupe_key),
  CHECK ((status = 'running') = (lease IS NOT NULL AND lease_until IS NOT NULL)),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts (tenant_id, id),
  FOREIGN KEY (tenant_id, deal_id) REFERENCES deals (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_run_id) REFERENCES agent_runs (tenant_id, id),
  FOREIGN KEY (tenant_id, started_by) REFERENCES memberships (tenant_id, user_id)
);
CREATE INDEX agent_runs_open ON agent_runs (tenant_id, status, run_after) WHERE status IN ('queued','running','waiting');
CREATE INDEX agent_runs_recent ON agent_runs (tenant_id, created_at DESC, id);
CREATE INDEX agent_runs_finished ON agent_runs (tenant_id, agent, finished_at DESC);
CREATE INDEX agent_runs_contact ON agent_runs (tenant_id, contact_id, created_at DESC);
CREATE INDEX agent_runs_parent ON agent_runs (tenant_id, parent_run_id);
CREATE TABLE agent_steps (                      -- append-only; the live map shows nothing else
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  run_id uuid NOT NULL,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  kind text NOT NULL CHECK (kind IN ('read','think','write','handoff','approval','note')),
  node text NOT NULL CHECK (node IN ('lead','reply','followup','manager','inquiries','customers','deals','tasks','reports','approvals','team')),
  body text NOT NULL,
  FOREIGN KEY (tenant_id, run_id) REFERENCES agent_runs (tenant_id, id)
);
CREATE INDEX agent_steps_run ON agent_steps (tenant_id, run_id, at);
CREATE INDEX agent_steps_time ON agent_steps (tenant_id, at DESC);
CREATE TABLE approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  run_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('reply','nudge')),
  channel text NOT NULL CHECK (channel IN ('email','sms')),
  draft text NOT NULL,
  final_text text,                              -- what the person approved, as they left it
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','approved','rejected','expired')),
  note text,
  decided_by uuid,
  decided_at timestamptz,
  sent_at timestamptz,
  sent_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- Approved means a signed-in person approved it, and only then can it have been sent.
  CHECK (status <> 'approved' OR (final_text IS NOT NULL AND decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (sent_at IS NULL OR (status = 'approved' AND sent_by IS NOT NULL)),
  FOREIGN KEY (tenant_id, run_id) REFERENCES agent_runs (tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts (tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES memberships (tenant_id, user_id),
  FOREIGN KEY (tenant_id, sent_by) REFERENCES memberships (tenant_id, user_id)
);
CREATE INDEX approvals_status ON approvals (tenant_id, status, created_at);
CREATE INDEX approvals_contact ON approvals (tenant_id, contact_id);
CREATE INDEX approvals_run ON approvals (tenant_id, run_id);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['agent_settings','agent_runs','agent_steps','approvals'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_only ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON agent_settings TO crm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_runs, approvals TO crm_app; -- DELETE only for erasure
GRANT SELECT, INSERT, DELETE ON agent_steps TO crm_app;

-- What the AI has cost, kept away from the dealership's own tables so erasing a
-- customer cannot lower it. Money is added here before a call is made and
-- corrected after, so a crash in between can only make it read too high.
CREATE TABLE agent_spend (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  month date NOT NULL,                          -- first day, UTC
  micros bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, month)
);
CREATE TABLE agent_spend_total (                -- everybody together; outlives a dealership that leaves
  month date PRIMARY KEY,
  micros bigint NOT NULL DEFAULT 0
);
GRANT SELECT, INSERT, UPDATE ON agent_spend, agent_spend_total TO crm_platform;
