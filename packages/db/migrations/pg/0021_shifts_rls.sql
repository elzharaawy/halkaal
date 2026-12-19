-- Row-level security for drawer shifts and cash movements (same policy as every tenant table).
-- Cash payments taken before shifts existed have no shift: payments_cash_needs_shift (0020) is
-- NOT VALID so it only checks new rows. Shifts are updated once, when they close; cash movements
-- are records of money in or out of the drawer and are never changed.
ALTER TABLE "shifts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "shifts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "shifts"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "shifts" TO tably_app;--> statement-breakpoint
REVOKE DELETE ON "shifts" FROM tably_app;--> statement-breakpoint
ALTER TABLE "cash_movements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cash_movements" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "cash_movements"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
GRANT SELECT, INSERT ON "cash_movements" TO tably_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "cash_movements" FROM tably_app;--> statement-breakpoint
CREATE TRIGGER cash_movements_immutable
  BEFORE UPDATE OR DELETE ON cash_movements
  FOR EACH ROW EXECUTE FUNCTION payments_forbid_mutation();--> statement-breakpoint
-- A closed shift stays as it was closed.
CREATE FUNCTION shifts_forbid_reopen() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'closed shifts cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER shifts_closed_immutable
  BEFORE UPDATE ON shifts
  FOR EACH ROW EXECUTE FUNCTION shifts_forbid_reopen();
