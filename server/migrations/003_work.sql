-- The jobs a dealership does for a customer: done, under way and planned.
-- Tasks are reminders with a date; these are the record of the work itself.
CREATE TABLE work_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  contact_id uuid NOT NULL,
  title text NOT NULL,
  service text,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','doing','waiting','done')),
  summary text,
  next_step text,
  url text CHECK (url ~ '^https?://'),
  owner_id uuid,
  created_by uuid,
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK ((status = 'done') = (done_at IS NOT NULL)),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships (tenant_id, user_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, user_id)
);
CREATE INDEX work_contact ON work_items (tenant_id, contact_id, updated_at DESC);
ALTER TABLE work_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_only ON work_items USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
GRANT SELECT, INSERT, UPDATE, DELETE ON work_items TO crm_app;
ALTER TABLE activities DROP CONSTRAINT activities_kind_check,
  ADD CONSTRAINT activities_kind_check CHECK (kind IN ('created','inquiry','note','call','text','email','visit','stage','task','assigned','consent','merged','edited','agent','work'));
