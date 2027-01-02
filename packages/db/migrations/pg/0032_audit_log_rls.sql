-- The audit log (plan §8.4): row-level security like every tenant table, and insert-only. Default privileges grant
-- UPDATE/DELETE on new tables, so take them back, and guard with a trigger that also stops the owner role.
ALTER TABLE "audit_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "audit_log"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
GRANT SELECT, INSERT ON "audit_log" TO tably_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "audit_log" FROM tably_app;--> statement-breakpoint
CREATE FUNCTION audit_log_forbid_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'the audit log is insert-only'
    USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER audit_log_immutable
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_forbid_mutation();
