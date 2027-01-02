-- Leave (phase 6 slice 6): tenant isolation; adjustments never change; requests only move forward and are never
-- approved by the person they are for (owners may, recorded); nothing about leave changes in an approved pay period.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['leave_policies', 'leave_adjustments', 'leave_requests']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id())',
      t
    );
  END LOOP;
END
$$;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "leave_policies", "leave_requests" TO tably_app;--> statement-breakpoint
REVOKE DELETE ON "leave_policies", "leave_requests" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "leave_adjustments" TO tably_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "leave_adjustments" FROM tably_app;--> statement-breakpoint

CREATE FUNCTION leave_adjustments_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    RAISE EXCEPTION 'a leave balance change is never changed or deleted' USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER leave_adjustments_guard BEFORE UPDATE OR DELETE ON "leave_adjustments"
  FOR EACH ROW EXECUTE FUNCTION leave_adjustments_guard();--> statement-breakpoint

-- Is any day from p_from to p_to inside a pay period that is no longer open?
CREATE FUNCTION time_locked_between(p_business uuid, p_from date, p_to date) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM pay_periods
      WHERE business_id = p_business AND status <> 'open' AND starts_on <= p_to AND ends_on >= p_from
    )
  $$;--> statement-breakpoint

-- A request is written once (pending); then decided once (approved or rejected) and an approved one may be cancelled;
-- a pending one may be cancelled too. Only the decision or cancellation columns change. Never deleted.
CREATE FUNCTION leave_requests_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    decision text[] := ARRAY['status', 'decided_by_membership_id', 'decided_by_name', 'decided_at', 'reject_reason',
      'self_approved', 'opened_shifts', 'cancelled_by_name', 'cancelled_at'];
    own boolean;
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'a leave request is never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF time_locked_between(NEW.business_id, NEW.starts_on, NEW.ends_on) THEN
      RAISE EXCEPTION 'TIMESHEET_LOCKED: those days are in an approved pay period' USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF NEW.status <> 'pending' OR NEW.self_approved THEN
        RAISE EXCEPTION 'a leave request starts pending' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF NOT ((OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected', 'cancelled'))
            OR (OLD.status = 'approved' AND NEW.status = 'cancelled'))
       OR (to_jsonb(NEW) - decision) <> (to_jsonb(OLD) - decision) THEN
      RAISE EXCEPTION 'a leave request only moves forward, and only its decision changes'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status = 'approved' THEN
      own := same_person(NEW.decided_by_membership_id, NEW.membership_id);
      IF NEW.decided_by_membership_id IS NULL THEN
        RAISE EXCEPTION 'an approval records who approved' USING ERRCODE = 'check_violation';
      END IF;
      IF own AND NOT NEW.self_approved THEN
        RAISE EXCEPTION 'OWN_TIME: another approver must approve your own leave' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.self_approved AND NOT (own AND is_owner_membership(NEW.decided_by_membership_id)) THEN
        RAISE EXCEPTION 'OWN_TIME: only an owner approves their own leave' USING ERRCODE = 'check_violation';
      END IF;
    ELSIF NEW.self_approved <> OLD.self_approved THEN
      RAISE EXCEPTION 'only an approval is self-approved' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END
  $$;--> statement-breakpoint
CREATE TRIGGER leave_requests_guard BEFORE INSERT OR UPDATE OR DELETE ON "leave_requests"
  FOR EACH ROW EXECUTE FUNCTION leave_requests_guard();
