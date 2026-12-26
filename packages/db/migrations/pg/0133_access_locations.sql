-- Where somebody has access can change now (all locations, or one), so it is read on every request like their role: it
-- counts at once, not when a token runs out. Same function, two more columns (the last ones: the API before this
-- reads the others by name).
DROP FUNCTION auth_access(uuid, uuid);--> statement-breakpoint
CREATE FUNCTION auth_access(p_user_id uuid, p_membership_id uuid)
  RETURNS TABLE (session_epoch integer, role_key text, permissions text[], business_id uuid, location_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT u.session_epoch, r.key, r.permissions, m.business_id, m.location_id
    FROM users u
    LEFT JOIN memberships m ON m.id = p_membership_id AND m.user_id = u.id AND m.is_active AND u.is_active
    LEFT JOIN roles r ON r.id = m.role_id AND r.org_id = m.org_id
    WHERE u.id = p_user_id
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_access(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_access(uuid, uuid) TO tably_app;
