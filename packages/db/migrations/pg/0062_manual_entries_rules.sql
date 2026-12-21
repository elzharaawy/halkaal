-- Manual journal entries (phase 5 slice 5): tenant isolation, no deletes, and a request that only moves forward.
ALTER TABLE "manual_entry_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "manual_entry_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "manual_entry_requests"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "manual_entry_requests" TO tably_app;--> statement-breakpoint
REVOKE DELETE ON "manual_entry_requests" FROM tably_app;--> statement-breakpoint

-- Who typed it, what it reverses and whose it is never change; the content changes only while a draft; the status
-- goes draft -> pending | posted | withdrawn, pending -> posted | rejected | withdrawn, and stops there. A posted
-- request names its entry. Rows are never deleted (the audit of who did what).
CREATE FUNCTION manual_entry_requests_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'manual entry requests are never deleted';
    END IF;
    IF NEW.id <> OLD.id OR NEW.org_id <> OLD.org_id OR NEW.business_id <> OLD.business_id
       OR NEW.kind <> OLD.kind OR NEW.requested_by_user_id <> OLD.requested_by_user_id
       OR NEW.requested_by_name <> OLD.requested_by_name OR NEW.requested_at <> OLD.requested_at
       OR NEW.reverses_entry_id IS DISTINCT FROM OLD.reverses_entry_id THEN
      RAISE EXCEPTION 'manual entry request % cannot change hands', OLD.id;
    END IF;
    IF OLD.status IN ('posted', 'rejected', 'withdrawn') THEN
      RAISE EXCEPTION 'manual entry request % is closed (%)', OLD.id, OLD.status;
    END IF;
    IF NOT (
      (OLD.status = 'draft' AND NEW.status IN ('draft', 'pending', 'posted', 'withdrawn'))
      OR (OLD.status = 'pending' AND NEW.status IN ('pending', 'posted', 'rejected', 'withdrawn'))
    ) THEN
      RAISE EXCEPTION 'manual entry request % cannot go from % to %', OLD.id, OLD.status, NEW.status;
    END IF;
    IF OLD.status <> 'draft' AND (
         NEW.entry_date <> OLD.entry_date OR NEW.description <> OLD.description
         OR NEW.note IS DISTINCT FROM OLD.note OR NEW.location_id IS DISTINCT FROM OLD.location_id
         OR NEW.auto_reverse_on IS DISTINCT FROM OLD.auto_reverse_on OR NEW.lines <> OLD.lines
         OR NEW.debit_minor <> OLD.debit_minor OR NEW.credit_minor <> OLD.credit_minor) THEN
      RAISE EXCEPTION 'manual entry request % can only be changed while a draft', OLD.id;
    END IF;
    IF NEW.status = 'posted' AND NEW.entry_id IS NULL THEN
      RAISE EXCEPTION 'a posted manual entry request names its journal entry';
    END IF;
    RETURN NEW;
  END
  $$;--> statement-breakpoint
CREATE TRIGGER manual_entry_requests_guard
  BEFORE UPDATE OR DELETE ON "manual_entry_requests"
  FOR EACH ROW EXECUTE FUNCTION manual_entry_requests_guard();
