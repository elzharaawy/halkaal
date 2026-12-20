-- Plan §8.5: a revoked or replaced Relay may still deliver the events it queued before the revocation, so money
-- records are never thrown away. The lookup now also finds revoked Relays and returns when they were revoked;
-- the API lets them use POST /relay/events only (everything else still answers 401).
DROP FUNCTION auth_relay_by_token_hash(text);--> statement-breakpoint
CREATE FUNCTION auth_relay_by_token_hash(p_token_hash text)
  RETURNS TABLE (device_id uuid, device_name text, org_id uuid, business_id uuid, location_id uuid, public_key text, revoked_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT d.id, d.name, d.org_id, d.business_id, d.location_id, d.public_key, d.revoked_at
    FROM devices d
    WHERE d.token_hash = p_token_hash AND d.kind = 'relay'
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_relay_by_token_hash(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_relay_by_token_hash(text) TO tably_app;
