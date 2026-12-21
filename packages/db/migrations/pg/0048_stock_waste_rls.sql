-- Row-level security for waste and transfers (same policy as every tenant table). Both are insert-only records.
ALTER TABLE "stock_waste" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stock_waste" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "stock_waste"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
ALTER TABLE "stock_transfers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stock_transfers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "stock_transfers"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "stock_waste" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "stock_waste" TO tably_app;--> statement-breakpoint
REVOKE ALL ON "stock_transfers" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "stock_transfers" TO tably_app;--> statement-breakpoint
CREATE FUNCTION stock_waste_forbid_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is a record: it cannot be changed', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER stock_waste_immutable
  BEFORE UPDATE OR DELETE ON stock_waste
  FOR EACH ROW EXECUTE FUNCTION stock_waste_forbid_mutation();--> statement-breakpoint
CREATE TRIGGER stock_transfers_immutable
  BEFORE UPDATE OR DELETE ON stock_transfers
  FOR EACH ROW EXECUTE FUNCTION stock_waste_forbid_mutation();
