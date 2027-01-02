-- A Relay credential must not work as a tablet token (PIN sign-in, orders, kitchen display): the device
-- lookup used by tablets now skips Relays, and Relays get their own lookup, which also returns the public
-- key that checks their request signatures.
CREATE OR REPLACE FUNCTION auth_device_by_token_hash(p_token_hash text)
  RETURNS TABLE (device_id uuid, device_name text, org_id uuid, business_id uuid, location_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT d.id, d.name, d.org_id, d.business_id, d.location_id
    FROM devices d
    WHERE d.token_hash = p_token_hash AND d.revoked_at IS NULL AND d.kind <> 'relay'
  $$;--> statement-breakpoint
CREATE FUNCTION auth_relay_by_token_hash(p_token_hash text)
  RETURNS TABLE (device_id uuid, device_name text, org_id uuid, business_id uuid, location_id uuid, public_key text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT d.id, d.name, d.org_id, d.business_id, d.location_id, d.public_key
    FROM devices d
    WHERE d.token_hash = p_token_hash AND d.revoked_at IS NULL AND d.kind = 'relay'
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_relay_by_token_hash(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_relay_by_token_hash(text) TO tably_app;--> statement-breakpoint
-- One active Relay per location.
CREATE UNIQUE INDEX devices_one_relay_per_location ON devices (location_id)
  WHERE kind = 'relay' AND revoked_at IS NULL;
