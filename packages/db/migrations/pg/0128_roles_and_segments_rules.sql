-- Customer segments: tenant isolation. A segment holds rules, never who is in it, so it may be deleted.
ALTER TABLE "customer_segments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_segments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "customer_segments"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "customer_segments" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "customer_segments" TO tably_app;--> statement-breakpoint

-- The five roles that come with Tably are written by the seed and migrations only, and what makes somebody an owner is
-- in no other role, whatever the app asks for.
CREATE FUNCTION roles_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF current_user <> 'tably_app' THEN
      RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END IF;
    IF TG_OP <> 'INSERT' AND OLD.is_system THEN
      RAISE EXCEPTION 'a role that comes with Tably does not change' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    IF NEW.is_system OR NEW.key NOT LIKE 'custom-%' OR 'org:manage' = ANY (NEW.permissions) THEN
      RAISE EXCEPTION 'only Tably makes its own roles, and only the Owner role is an owner'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'UPDATE' AND (NEW.key <> OLD.key OR NEW.org_id <> OLD.org_id) THEN
      RAISE EXCEPTION 'a role keeps its key' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END
  $$;--> statement-breakpoint
CREATE TRIGGER roles_guard BEFORE INSERT OR UPDATE OR DELETE ON "roles"
  FOR EACH ROW EXECUTE FUNCTION roles_guard();--> statement-breakpoint

-- What a signed-in person may do now, read on every request before the tenant is known: the ids come from a token this
-- API signed. No role when their access was removed.
CREATE FUNCTION auth_access(p_user_id uuid, p_membership_id uuid)
  RETURNS TABLE (session_epoch integer, role_key text, permissions text[])
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT u.session_epoch, r.key, r.permissions
    FROM users u
    LEFT JOIN memberships m ON m.id = p_membership_id AND m.user_id = u.id AND m.is_active AND u.is_active
    LEFT JOIN roles r ON r.id = m.role_id AND r.org_id = m.org_id
    WHERE u.id = p_user_id
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_access(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_access(uuid, uuid) TO tably_app;
