-- Row-level security for stock reconciliations (same policy as every tenant table); insert-only records.
ALTER TABLE stock_reconciliations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE stock_reconciliations FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON stock_reconciliations
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON stock_reconciliations FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON stock_reconciliations TO tably_app;--> statement-breakpoint
CREATE TRIGGER stock_reconciliations_immutable BEFORE UPDATE OR DELETE ON stock_reconciliations
  FOR EACH ROW EXECUTE FUNCTION stock_waste_forbid_mutation();--> statement-breakpoint

-- The hourly reconciliation job runs for every business that keeps stock. Like the auth lookups, this narrow
-- SECURITY DEFINER function is a cross-tenant read: it returns ids only, and the job then reads each business
-- through withTenant as usual.
CREATE FUNCTION stock_reconcile_targets()
  RETURNS TABLE (org_id uuid, business_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT l.org_id, l.business_id FROM stock_levels l ORDER BY 1, 2
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION stock_reconcile_targets() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION stock_reconcile_targets() TO tably_app;
