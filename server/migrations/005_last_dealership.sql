-- Sign-in opens the dealership someone used last, not the one that added them first.
ALTER TABLE memberships ADD COLUMN last_used_at timestamptz;
