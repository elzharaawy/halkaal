-- The lines of a supplier bill typed by hand (docs/phase-8-plan.md §4.2). Same policy as every tenant table, and like the
-- bill itself they are insert-only: a mistake is corrected with a credit note. Nothing is written into older bills:
-- they keep line_count 0 and open as one line.
ALTER TABLE "supplier_bill_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "supplier_bill_lines"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "supplier_bill_lines" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "supplier_bill_lines" TO tably_app;--> statement-breakpoint
CREATE TRIGGER supplier_bill_lines_immutable BEFORE UPDATE OR DELETE ON supplier_bill_lines
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint

-- At commit a bill has the lines it says it has, they add up to its total, and each goes to an account of its business.
CREATE FUNCTION supplier_bill_assert_lines(bill uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  b record;
  n integer;
  total bigint;
  strays integer;
BEGIN
  SELECT business_id, line_count, total_minor INTO b FROM supplier_bills WHERE id = bill;
  SELECT count(*), coalesce(sum(l.total_minor), 0), count(*) FILTER (WHERE a.business_id <> b.business_id)
    INTO n, total, strays
    FROM supplier_bill_lines l JOIN accounts a ON a.id = l.account_id
    WHERE l.bill_id = bill;
  IF n <> b.line_count THEN
    RAISE EXCEPTION 'supplier bill % has % lines, not %', bill, n, b.line_count
      USING ERRCODE = 'check_violation';
  END IF;
  IF n > 0 AND total <> b.total_minor THEN
    RAISE EXCEPTION 'the lines of supplier bill % add up to %, not %', bill, total, b.total_minor
      USING ERRCODE = 'check_violation';
  END IF;
  IF strays > 0 THEN
    RAISE EXCEPTION 'supplier bill % has a line on an account of another business', bill
      USING ERRCODE = 'check_violation';
  END IF;
END
$$;--> statement-breakpoint
CREATE FUNCTION supplier_bill_check() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM supplier_bill_assert_lines(NEW.id);
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION supplier_bill_line_check() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM supplier_bill_assert_lines(NEW.bill_id);
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER supplier_bills_add_up AFTER INSERT ON supplier_bills
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION supplier_bill_check();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER supplier_bill_lines_add_up AFTER INSERT ON supplier_bill_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION supplier_bill_line_check();--> statement-breakpoint

-- The hourly check also compares what is owed to suppliers with the books, so it runs for a business that has bills
-- but keeps no stock, too. Ids only, as before.
CREATE OR REPLACE FUNCTION stock_reconcile_targets()
  RETURNS TABLE (org_id uuid, business_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT l.org_id, l.business_id FROM stock_levels l
    UNION
    SELECT b.org_id, b.business_id FROM supplier_bills b
    ORDER BY 1, 2
  $$;
