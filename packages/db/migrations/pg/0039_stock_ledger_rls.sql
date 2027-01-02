-- Row-level security for the stock ledger tables (same policy as every tenant table), then who may change what.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_levels', 'stock_movements', 'stock_counts', 'stock_count_lines']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id())',
      t
    );
    EXECUTE format('REVOKE ALL ON %I FROM tably_app', t);
  END LOOP;
END
$$;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "stock_levels" TO tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "stock_counts" TO tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "stock_count_lines" TO tably_app;--> statement-breakpoint
-- Movements are history: insert-only. A mistake is a reversing movement.
GRANT SELECT, INSERT ON "stock_movements" TO tably_app;--> statement-breakpoint
CREATE FUNCTION stock_movements_forbid_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'stock movements are immutable: record a reversing movement instead'
    USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER stock_movements_immutable
  BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION stock_movements_forbid_mutation();--> statement-breakpoint
-- A posted count stays as it was posted, lines included.
CREATE FUNCTION stock_counts_forbid_posted_change() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'posted' THEN
    RAISE EXCEPTION 'posted stock counts cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER stock_counts_posted_immutable
  BEFORE UPDATE OR DELETE ON stock_counts
  FOR EACH ROW EXECUTE FUNCTION stock_counts_forbid_posted_change();--> statement-breakpoint
CREATE FUNCTION stock_count_lines_forbid_posted_change() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  parent_status text;
BEGIN
  SELECT status INTO parent_status FROM stock_counts
    WHERE id = CASE WHEN TG_OP = 'INSERT' THEN NEW.count_id ELSE OLD.count_id END;
  IF parent_status = 'posted' THEN
    RAISE EXCEPTION 'the lines of a posted stock count cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER stock_count_lines_posted_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON stock_count_lines
  FOR EACH ROW EXECUTE FUNCTION stock_count_lines_forbid_posted_change();
