-- Optional two-step sign-in (a 6-digit code from an authenticator app).
-- Off for everyone until a person turns it on in My account.
--
-- totp_secret is encrypted by the app (AES-256-GCM, see server/totp.ts); a
-- secret with no totp_enabled_at is one being set up and not yet confirmed.
-- totp_last_step: the last 30-second step whose code was used, so a code works once.
ALTER TABLE users ADD COLUMN totp_secret text;
ALTER TABLE users ADD COLUMN totp_enabled_at timestamptz;
ALTER TABLE users ADD COLUMN totp_last_step bigint;
ALTER TABLE users ADD CONSTRAINT users_totp_needs_secret CHECK (totp_enabled_at IS NULL OR totp_secret IS NOT NULL);

-- One-time recovery codes, stored as a keyed hash.
CREATE TABLE recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  code_hash text NOT NULL UNIQUE,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX recovery_codes_user ON recovery_codes (user_id) WHERE used_at IS NULL;

-- After the right password, before the code. Stored hashed.
-- password_mark is a hash of the password hash at the time, so a ticket dies when the password changes.
CREATE TABLE sign_in_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES users(id),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  support_reason text CHECK (support_reason IS NULL OR length(btrim(support_reason)) > 0),
  password_mark text NOT NULL,
  tries int NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sign_in_tickets_user ON sign_in_tickets (user_id);

-- Platform only, like the other login tables: the app's own login cannot see them.
GRANT SELECT, INSERT, UPDATE, DELETE ON recovery_codes, sign_in_tickets TO crm_platform;
