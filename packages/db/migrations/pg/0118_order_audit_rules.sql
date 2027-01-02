-- Sign-offs of the order audit inbox: tenant isolation, and records that are only ever added.
ALTER TABLE "order_audit_signoffs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order_audit_signoffs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "order_audit_signoffs"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "order_audit_signoffs" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "order_audit_signoffs" TO tably_app;--> statement-breakpoint
CREATE FUNCTION order_audit_signoffs_forbid_mutation() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    RAISE EXCEPTION 'order_audit_signoffs rows are never changed or deleted'
      USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER order_audit_signoffs_immutable BEFORE UPDATE OR DELETE ON "order_audit_signoffs"
  FOR EACH ROW EXECUTE FUNCTION order_audit_signoffs_forbid_mutation();
