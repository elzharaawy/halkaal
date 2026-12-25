-- Changes to a plan made by hand by Tably's operator (phase 7 plan §0). Isolated like every tenant table; the app may
-- only read them (the operator command writes as the schema owner), and nobody changes or deletes one.
ALTER TABLE "subscription_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "subscription_changes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "subscription_changes"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON "subscription_changes" FROM tably_app;--> statement-breakpoint
GRANT SELECT ON "subscription_changes" TO tably_app;--> statement-breakpoint
CREATE FUNCTION subscription_changes_insert_only() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    RAISE EXCEPTION 'Subscription changes are a record: they are never changed or deleted'
      USING ERRCODE = 'check_violation';
  END $$;--> statement-breakpoint
CREATE TRIGGER subscription_changes_insert_only BEFORE UPDATE OR DELETE ON "subscription_changes"
  FOR EACH ROW EXECUTE FUNCTION subscription_changes_insert_only();
