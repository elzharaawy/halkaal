-- Nobody approves their own hours (phase 6, after slice 5): an edit of someone's time is applied, and their timesheet
-- approved, by another person with time:approve. Owners may do it for themselves, and it is recorded (self_approved).
-- The API refuses it first (403 OWN_TIME); these triggers back it up.

-- Same person: two memberships of the same user (a user may hold several memberships in one organisation).
CREATE FUNCTION same_person(a uuid, b uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM memberships x JOIN memberships y ON y.user_id = x.user_id WHERE x.id = a AND y.id = b
    )
  $$;--> statement-breakpoint

CREATE FUNCTION is_owner_membership(m uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM memberships x JOIN roles r ON r.id = x.role_id WHERE x.id = m AND r.key = 'owner'
    )
  $$;--> statement-breakpoint

-- Who decides an edit is recorded with it; applying one's own is an owner's, flagged; a rejection is never flagged.
CREATE FUNCTION time_entry_changes_own_time() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    person uuid;
    own boolean;
  BEGIN
    IF NEW.status = 'pending' THEN
      IF NEW.self_approved THEN
        RAISE EXCEPTION 'an edit waiting is not approved yet' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.decided_by_membership_id IS NULL THEN
      RAISE EXCEPTION 'a decided edit records who decided it' USING ERRCODE = 'check_violation';
    END IF;
    SELECT e.membership_id INTO person FROM time_entries e WHERE e.id = NEW.entry_id;
    own := same_person(NEW.decided_by_membership_id, person);
    IF NEW.status = 'rejected' THEN
      IF NEW.self_approved THEN
        RAISE EXCEPTION 'a rejected edit is not approved' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF own AND NOT NEW.self_approved THEN
      RAISE EXCEPTION 'OWN_TIME: another approver must apply an edit of your own hours' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.self_approved AND NOT (own AND is_owner_membership(NEW.decided_by_membership_id)) THEN
      RAISE EXCEPTION 'OWN_TIME: only an owner approves their own hours' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END
  $$;--> statement-breakpoint
CREATE TRIGGER time_entry_changes_own_time BEFORE INSERT OR UPDATE ON "time_entry_changes"
  FOR EACH ROW EXECUTE FUNCTION time_entry_changes_own_time();--> statement-breakpoint

-- The decision now includes who decided and whether it was their own.
CREATE OR REPLACE FUNCTION time_entry_changes_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    decision text[] := ARRAY['status', 'decided_by_name', 'decided_by_membership_id', 'decided_at', 'reject_reason', 'self_approved'];
    locked boolean;
  BEGIN
    IF TG_OP = 'INSERT' THEN
      SELECT time_locked(e.business_id, e.trading_day) INTO locked FROM time_entries e WHERE e.id = NEW.entry_id;
      IF locked THEN
        RAISE EXCEPTION 'TIMESHEET_LOCKED: that day is in an approved pay period' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.status = 'pending' AND NEW.status IN ('applied', 'rejected')
       AND (to_jsonb(NEW) - decision) = (to_jsonb(OLD) - decision) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'a time entry edit is only ever decided once, never otherwise changed or deleted'
      USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint

CREATE FUNCTION timesheet_approvals_own_time() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    own boolean := same_person(NEW.approved_by_membership_id, NEW.membership_id);
  BEGIN
    IF own AND NOT NEW.self_approved THEN
      RAISE EXCEPTION 'OWN_TIME: another approver must approve your own timesheet' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.self_approved AND NOT (own AND is_owner_membership(NEW.approved_by_membership_id)) THEN
      RAISE EXCEPTION 'OWN_TIME: only an owner approves their own timesheet' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END
  $$;--> statement-breakpoint
CREATE TRIGGER timesheet_approvals_own_time BEFORE INSERT ON "timesheet_approvals"
  FOR EACH ROW EXECUTE FUNCTION timesheet_approvals_own_time();
