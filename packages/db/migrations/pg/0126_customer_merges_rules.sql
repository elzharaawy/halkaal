-- Merged customers: tenant isolation, and a record that is only ever added.
ALTER TABLE "customer_merges" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_merges" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "customer_merges"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "customer_merges" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "customer_merges" TO tably_app;--> statement-breakpoint
CREATE FUNCTION customer_merges_forbid_mutation() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    RAISE EXCEPTION 'customer_merges rows are never changed or deleted'
      USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER customer_merges_immutable BEFORE UPDATE OR DELETE ON "customer_merges"
  FOR EACH ROW EXECUTE FUNCTION customer_merges_forbid_mutation();
