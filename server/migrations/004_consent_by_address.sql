-- Permission and opt-outs are about an address or number, not about the record
-- it happens to be written on.

-- Which email or number each row of evidence is about. Null only for "stop" from
-- somebody whose address we did not have.
ALTER TABLE consent_events ADD COLUMN address text;
CREATE INDEX consent_stops ON consent_events (tenant_id, address) WHERE kind = 'withdrawn';

-- The one place that says "do not use this". The dnc_* columns on contacts are a
-- copy kept by the triggers below. Lifting one is deleting the row; the evidence
-- stays in consent_events.
CREATE TABLE opt_outs (
  tenant_id uuid NOT NULL DEFAULT app_tenant() REFERENCES tenants(id),
  channel text NOT NULL CHECK (channel IN ('email','sms','phone')),
  address text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, channel, address)
);
ALTER TABLE opt_outs ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_only ON opt_outs USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
GRANT SELECT, INSERT, DELETE ON opt_outs TO crm_app;

-- A contact's flag is on when its address is opted out. A flag that is on stays
-- on when the address changes: the person asked us to stop, so it covers the new
-- one too. The locks are the ones createLead takes; here they only matter when a
-- caller did not already hold them.
CREATE FUNCTION contact_flags() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF ROW(NEW.email, NEW.phone, NEW.dnc_email, NEW.dnc_sms, NEW.dnc_phone) IS NOT DISTINCT FROM ROW(OLD.email, OLD.phone, OLD.dnc_email, OLD.dnc_sms, OLD.dnc_phone) THEN RETURN NEW; END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text || 'e:' || NEW.email, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text || 'p:' || NEW.phone, 0));
  NEW.dnc_email := NEW.dnc_email OR EXISTS (SELECT 1 FROM opt_outs o WHERE o.tenant_id = NEW.tenant_id AND o.channel = 'email' AND o.address = NEW.email);
  NEW.dnc_sms := NEW.dnc_sms OR EXISTS (SELECT 1 FROM opt_outs o WHERE o.tenant_id = NEW.tenant_id AND o.channel = 'sms' AND o.address = NEW.phone);
  NEW.dnc_phone := NEW.dnc_phone OR EXISTS (SELECT 1 FROM opt_outs o WHERE o.tenant_id = NEW.tenant_id AND o.channel = 'phone' AND o.address = NEW.phone);
  RETURN NEW;
END $$;
CREATE FUNCTION contact_opts_out() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO opt_outs (tenant_id, channel, address)
    SELECT NEW.tenant_id, v.channel, v.address
    FROM (VALUES ('email', NEW.email, NEW.dnc_email), ('sms', NEW.phone, NEW.dnc_sms), ('phone', NEW.phone, NEW.dnc_phone)) v (channel, address, flag)
    WHERE v.flag AND v.address IS NOT NULL
    ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
-- Turning one on or off reaches every record with that address.
CREATE FUNCTION opt_out_reaches() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o opt_outs;
  flag boolean := TG_OP = 'INSERT';
BEGIN
  IF flag THEN o := NEW; ELSE o := OLD; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(o.tenant_id::text || CASE o.channel WHEN 'email' THEN 'e:' ELSE 'p:' END || o.address, 0));
  IF o.channel = 'email' THEN UPDATE contacts SET dnc_email = flag WHERE tenant_id = o.tenant_id AND email = o.address AND dnc_email <> flag;
  ELSIF o.channel = 'sms' THEN UPDATE contacts SET dnc_sms = flag WHERE tenant_id = o.tenant_id AND phone = o.address AND dnc_sms <> flag;
  ELSE UPDATE contacts SET dnc_phone = flag WHERE tenant_id = o.tenant_id AND phone = o.address AND dnc_phone <> flag;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER contact_flags BEFORE INSERT OR UPDATE OF email, phone, dnc_email, dnc_sms, dnc_phone ON contacts FOR EACH ROW EXECUTE FUNCTION contact_flags();
CREATE TRIGGER contact_opts_out AFTER INSERT OR UPDATE OF email, phone, dnc_email, dnc_sms, dnc_phone ON contacts FOR EACH ROW
  WHEN (NEW.dnc_email OR NEW.dnc_sms OR NEW.dnc_phone) EXECUTE FUNCTION contact_opts_out();
CREATE TRIGGER opt_out_reaches AFTER INSERT OR DELETE ON opt_outs FOR EACH ROW EXECUTE FUNCTION opt_out_reaches();

-- What we already have: evidence is taken to be about the address now on the record.
UPDATE consent_events e SET address = CASE e.channel WHEN 'email' THEN c.email ELSE c.phone END FROM contacts c WHERE c.id = e.contact_id;
INSERT INTO opt_outs (tenant_id, channel, address)
  SELECT c.tenant_id, v.channel, v.address
  FROM contacts c, LATERAL (VALUES ('email', c.email, c.dnc_email), ('sms', c.phone, c.dnc_sms), ('phone', c.phone, c.dnc_phone)) v (channel, address, flag)
  WHERE v.flag AND v.address IS NOT NULL ON CONFLICT DO NOTHING;

-- Only a fingerprint of a form's idempotency key is kept, so it can outlive an
-- erased person and still stop the same submission from bringing them back.
UPDATE lead_submissions SET idempotency_key = encode(sha256(convert_to(tenant_id::text || ':' || idempotency_key, 'UTF8')), 'hex') WHERE idempotency_key IS NOT NULL;
