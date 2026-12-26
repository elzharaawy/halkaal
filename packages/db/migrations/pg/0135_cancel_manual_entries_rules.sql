-- Changing and deleting posted manual entries: how a request cancels an entry, and what it corrects, never change.
-- The rest is as in 0062.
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
-- Owners and bookkeepers change posted entries; only owners delete them (the seed writes system roles again). Roles that
-- owners made themselves stay as they are.
UPDATE roles SET permissions = array_append(permissions, 'finance:edit_posted')
  WHERE is_system AND key IN ('owner', 'bookkeeper') AND NOT ('finance:edit_posted' = ANY (permissions));--> statement-breakpoint
UPDATE roles SET permissions = array_append(permissions, 'finance:delete_posted')
  WHERE is_system AND key = 'owner' AND NOT ('finance:delete_posted' = ANY (permissions));
