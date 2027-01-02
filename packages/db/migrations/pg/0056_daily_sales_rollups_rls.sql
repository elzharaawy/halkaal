-- Row-level security for daily sales rollups (same policy as every tenant table). A cache: rebuilt in place, never deleted.
ALTER TABLE daily_sales_rollups ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE daily_sales_rollups FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON daily_sales_rollups
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON daily_sales_rollups FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON daily_sales_rollups TO tably_app;--> statement-breakpoint

-- The rollup job's to-do list: every location and trading day since p_since whose sale and refund entries no longer
-- match the count its rollup was built from (or that has none). Like stock_reconcile_targets(), a narrow SECURITY
-- DEFINER cross-tenant read that returns ids and days only; the job then rebuilds each day through withTenant.
CREATE FUNCTION sales_rollup_targets(p_since date)
  RETURNS TABLE (org_id uuid, location_id uuid, day date)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT e.org_id, e.location_id, e.day
    FROM (
      SELECT je.org_id, je.location_id, je.entry_date AS day, count(*)::int AS n
      FROM journal_entries je
      WHERE je.source_type IN ('order', 'refund') AND je.location_id IS NOT NULL AND je.entry_date >= p_since
      GROUP BY 1, 2, 3
    ) e
    LEFT JOIN daily_sales_rollups r ON r.location_id = e.location_id AND r.day = e.day
    WHERE r.entries IS DISTINCT FROM e.n
    ORDER BY 1, 2, 3
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION sales_rollup_targets(date) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION sales_rollup_targets(date) TO tably_app;
