-- Cash flow statement and balance transfers (docs/phase-9-plan.md §5). No existing row changes but the roles' permissions.
ALTER TABLE "account_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_changes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "account_changes"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "account_changes" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "account_changes" TO tably_app;--> statement-breakpoint
CREATE TRIGGER account_changes_immutable BEFORE UPDATE OR DELETE ON account_changes
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint

-- Which form made a request never changes. The rest is as in 0135.
CREATE OR REPLACE FUNCTION manual_entry_requests_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'manual entry requests are never deleted';
    END IF;
    IF NEW.id <> OLD.id OR NEW.org_id <> OLD.org_id OR NEW.business_id <> OLD.business_id
       OR NEW.kind <> OLD.kind OR NEW.requested_by_user_id <> OLD.requested_by_user_id
       OR NEW.requested_by_name <> OLD.requested_by_name OR NEW.requested_at <> OLD.requested_at
       OR NEW.reverses_entry_id IS DISTINCT FROM OLD.reverses_entry_id
       OR NEW.form IS DISTINCT FROM OLD.form
       OR NEW.cancels IS DISTINCT FROM OLD.cancels
       OR NEW.corrects_entry_id IS DISTINCT FROM OLD.corrects_entry_id THEN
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

-- Owners and bookkeepers get both; roles of the business's own, the one that goes with what they do in the books today.
UPDATE roles SET permissions = array_append(permissions, 'finance:cash_flow')
  WHERE ((is_system AND key IN ('owner', 'bookkeeper')) OR (NOT is_system AND 'finance:view' = ANY (permissions)))
    AND NOT ('finance:cash_flow' = ANY (permissions));--> statement-breakpoint
UPDATE roles SET permissions = array_append(permissions, 'finance:transfer')
  WHERE ((is_system AND key IN ('owner', 'bookkeeper')) OR (NOT is_system AND 'finance:manage' = ANY (permissions)))
    AND NOT ('finance:transfer' = ANY (permissions));
