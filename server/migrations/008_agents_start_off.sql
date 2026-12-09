-- A real account starts with its agents off; someone there switches them on.
GRANT INSERT ON agent_settings TO crm_platform;       -- account setup; still under RLS
ALTER TABLE agent_settings ALTER COLUMN enabled SET DEFAULT false;
