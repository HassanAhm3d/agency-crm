-- Where a customer really is, set by a person dropping a pin. Separate from
-- lat/lng, which is only the centre of their city.
ALTER TABLE contacts
  ADD COLUMN address text,
  ADD COLUMN pin_lat double precision CHECK (pin_lat BETWEEN -90 AND 90),
  ADD COLUMN pin_lng double precision CHECK (pin_lng BETWEEN -180 AND 180),
  ADD CONSTRAINT pin_complete CHECK ((pin_lat IS NULL) = (pin_lng IS NULL));
