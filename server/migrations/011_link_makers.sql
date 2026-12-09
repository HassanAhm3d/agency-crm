-- Who made each invite or reset link. When that person loses access or is
-- demoted, the links they made stop working too, so nobody can leave a back
-- door open on their way out. Empty = made by the agency.
-- No foreign key on purpose: a creator who no longer exists means the link is refused.
ALTER TABLE auth_links ADD COLUMN created_by uuid;
CREATE INDEX auth_links_creator ON auth_links (tenant_id, created_by) WHERE used_at IS NULL;

-- A support session is look-only because it has a reason; a blank one must never exist.
ALTER TABLE auth_links ADD CONSTRAINT auth_links_support_reason CHECK (kind <> 'support' OR length(btrim(reason)) > 0) NOT VALID;
ALTER TABLE sessions ADD CONSTRAINT sessions_support_reason CHECK (support_reason IS NULL OR length(btrim(support_reason)) > 0) NOT VALID;
