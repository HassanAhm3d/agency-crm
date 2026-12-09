-- Run by crm_owner (never a superuser). Two restricted roles use the result:
--   crm_app      dealership data only, always through row-level security
--   crm_platform logins, sessions, dealerships; cannot read dealership data
-- Neither owns anything.

-- ── Platform tables ─────────────────────────────────────────────────────────
CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  timezone text NOT NULL DEFAULT 'America/Toronto',
  city text,
  mailing_address text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  name text NOT NULL,
  password_hash text NOT NULL,
  is_staff boolean NOT NULL DEFAULT false,      -- AI Advanced Gen; grants nothing by itself
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));
CREATE TABLE memberships (                      -- disabled, never deleted: history points at them
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  role text NOT NULL CHECK (role IN ('owner','manager','rep')),
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  support_reason text,                          -- set = read-only agency support session
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE TABLE auth_links (                       -- single-use, stored hashed
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('invite','reset','support')),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid REFERENCES users(id),            -- reset, support
  email text,                                   -- invite
  role text CHECK (role IN ('owner','manager','rep')),
  reason text,                                  -- support
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'invite' OR (email IS NOT NULL AND role IS NOT NULL)),
  CHECK (kind = 'invite' OR user_id IS NOT NULL),
  CHECK (kind <> 'support' OR reason IS NOT NULL)
);
CREATE TABLE api_keys (                         -- website lead intake
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  hint text NOT NULL,                           -- last 4 characters, for recognising it
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── Dealership tables. Every row has tenant_id and every foreign key includes
--    it: FK checks ignore RLS, so this is what stops cross-dealer references. ─
CREATE FUNCTION app_tenant() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE TABLE stages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  name text NOT NULL,
  position integer NOT NULL,
  kind text NOT NULL DEFAULT 'open' CHECK (kind IN ('open','won','lost')),
  archived_at timestamptz,
  UNIQUE (tenant_id, id)
);
CREATE TABLE contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  name text NOT NULL,
  email text,                                   -- lower-cased
  phone text,                                   -- E.164
  city text, lat double precision, lng double precision, -- from our own city list
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('website','phone','facebook','instagram','walk_in','referral','import','manual')),
  interest text,
  assigned_to uuid,
  dnc_email boolean NOT NULL DEFAULT false,     -- do not contact
  dnc_sms boolean NOT NULL DEFAULT false,
  dnc_phone boolean NOT NULL DEFAULT false,
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, assigned_to) REFERENCES memberships (tenant_id, user_id)
);
CREATE INDEX contacts_recent ON contacts (tenant_id, last_activity_at DESC);
CREATE INDEX contacts_email ON contacts (tenant_id, email);
CREATE INDEX contacts_phone ON contacts (tenant_id, phone);
CREATE TABLE deals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  contact_id uuid NOT NULL,
  stage_id uuid NOT NULL,
  title text NOT NULL,
  value_cents bigint NOT NULL DEFAULT 0 CHECK (value_cents BETWEEN 0 AND 100000000000),
  position double precision NOT NULL DEFAULT 0,
  assigned_to uuid,
  lost_reason text,
  last_touch_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,                        -- set on entering won/lost, cleared on leaving
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts (tenant_id, id),
  FOREIGN KEY (tenant_id, stage_id) REFERENCES stages (tenant_id, id),
  FOREIGN KEY (tenant_id, assigned_to) REFERENCES memberships (tenant_id, user_id)
);
CREATE INDEX deals_board ON deals (tenant_id, stage_id, position);
CREATE INDEX deals_contact ON deals (tenant_id, contact_id);
CREATE TABLE deal_events (                      -- stage history; first row has no from_stage
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  deal_id uuid NOT NULL,
  from_stage_id uuid,
  to_stage_id uuid NOT NULL,
  user_id uuid,                                 -- null = system
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, deal_id) REFERENCES deals (tenant_id, id),
  FOREIGN KEY (tenant_id, from_stage_id) REFERENCES stages (tenant_id, id),
  FOREIGN KEY (tenant_id, to_stage_id) REFERENCES stages (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES memberships (tenant_id, user_id)
);
CREATE INDEX deal_events_deal ON deal_events (tenant_id, deal_id, created_at);
CREATE TABLE lead_submissions (                 -- one per inquiry, however many per contact
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  contact_id uuid NOT NULL,
  deal_id uuid,
  source text NOT NULL,
  page text,
  interest text,
  message text,
  raw jsonb,
  idempotency_key text,
  received_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,                     -- first call/text/email/visit afterwards
  responded_by uuid,
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts (tenant_id, id),
  FOREIGN KEY (tenant_id, deal_id) REFERENCES deals (tenant_id, id),
  FOREIGN KEY (tenant_id, responded_by) REFERENCES memberships (tenant_id, user_id)
);
CREATE INDEX submissions_time ON lead_submissions (tenant_id, received_at DESC);
CREATE INDEX submissions_contact ON lead_submissions (tenant_id, contact_id);
CREATE UNIQUE INDEX submissions_once ON lead_submissions (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE consent_events (                   -- append-only evidence; cannot be recreated later
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  contact_id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('email','sms','phone')),
  kind text NOT NULL CHECK (kind IN ('express','implied_inquiry','implied_purchase','withdrawn')),
  wording text,                                 -- exactly what the person agreed to
  source text NOT NULL,
  expires_at timestamptz,
  user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES memberships (tenant_id, user_id)
);
CREATE INDEX consent_contact ON consent_events (tenant_id, contact_id, channel, created_at DESC);
CREATE TABLE activities (                       -- the contact's timeline
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  contact_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('created','inquiry','note','call','text','email','visit','stage','task','assigned','consent','merged','edited','agent')),
  body text NOT NULL,
  user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES memberships (tenant_id, user_id)
);
CREATE INDEX activities_contact ON activities (tenant_id, contact_id, created_at DESC);
CREATE TABLE tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  contact_id uuid,
  deal_id uuid,
  title text NOT NULL,
  notes text,
  due_at timestamptz,
  assigned_to uuid,
  done_at timestamptz,
  done_by uuid,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts (tenant_id, id),
  FOREIGN KEY (tenant_id, deal_id) REFERENCES deals (tenant_id, id),
  FOREIGN KEY (tenant_id, assigned_to) REFERENCES memberships (tenant_id, user_id),
  FOREIGN KEY (tenant_id, done_by) REFERENCES memberships (tenant_id, user_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, user_id)
);
CREATE INDEX tasks_due ON tasks (tenant_id, assigned_to, due_at) WHERE done_at IS NULL;
CREATE INDEX tasks_contact ON tasks (tenant_id, contact_id);
CREATE TABLE audit_log (                        -- who did what; ids only, never customer details
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  actor text NOT NULL,                          -- user id, 'agency', or 'system'
  action text NOT NULL,
  target text,
  detail jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_time ON audit_log (tenant_id, created_at DESC);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['stages','contacts','deals','deal_events','lead_submissions','consent_events','activities','tasks','audit_log'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_only ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t);
  END LOOP;
END $$;

-- Explicit grants only. A new table is unreachable until a migration grants it.
GRANT USAGE ON SCHEMA public TO crm_app, crm_platform;
GRANT EXECUTE ON FUNCTION app_tenant() TO crm_app, crm_platform;
GRANT SELECT, INSERT, UPDATE, DELETE ON contacts, deals, lead_submissions, activities, tasks TO crm_app;
GRANT SELECT, INSERT, UPDATE ON stages TO crm_app;
GRANT SELECT, INSERT, DELETE ON deal_events, consent_events TO crm_app; -- DELETE only for erasure
GRANT SELECT, INSERT ON audit_log TO crm_app;
GRANT SELECT, INSERT, UPDATE ON tenants, users, memberships, api_keys TO crm_platform;
GRANT SELECT, INSERT, UPDATE, DELETE ON sessions, auth_links TO crm_platform;
GRANT INSERT ON stages, audit_log TO crm_platform;    -- dealership setup; still under RLS
