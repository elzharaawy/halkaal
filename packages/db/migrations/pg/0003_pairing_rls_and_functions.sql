-- Row-level security for device_pairing_codes, and the one cross-tenant function a brand-new
-- terminal/KDS needs: exchanging a pairing code for a device token before it has any identity.

ALTER TABLE device_pairing_codes ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE device_pairing_codes FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON device_pairing_codes
  USING (org_id = app_current_org_id())
  WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON device_pairing_codes TO tably_app;--> statement-breakpoint

-- Consumes a valid, unused, unexpired code and registers the device in one atomic statement.
-- Returns no rows if the code is unknown, used or expired.
CREATE FUNCTION auth_consume_pairing_code(p_code_hash text, p_device_token_hash text)
  RETURNS TABLE (
    device_id uuid,
    device_name text,
    kind text,
    org_id uuid,
    business_id uuid,
    business_name text,
    location_id uuid,
    location_name text
  )
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    c device_pairing_codes%ROWTYPE;
    d uuid;
  BEGIN
    UPDATE device_pairing_codes
       SET used_at = now()
     WHERE code_hash = p_code_hash AND used_at IS NULL AND expires_at > now()
    RETURNING * INTO c;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    INSERT INTO devices (org_id, business_id, location_id, name, kind, token_hash)
      VALUES (c.org_id, c.business_id, c.location_id, c.name, c.kind, p_device_token_hash)
      RETURNING id INTO d;
    RETURN QUERY
      SELECT d, c.name, c.kind, c.org_id, c.business_id, b.name, c.location_id, l.name
        FROM businesses b, locations l
       WHERE b.id = c.business_id AND l.id = c.location_id;
  END
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION auth_consume_pairing_code(text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_consume_pairing_code(text, text) TO tably_app;
