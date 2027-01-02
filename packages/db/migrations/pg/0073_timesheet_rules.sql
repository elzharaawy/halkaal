-- Timesheets (phase 6 slice 4): tenant isolation, edits kept forever, and pay periods that lock their time.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pay_periods', 'time_entry_changes', 'timesheet_approvals']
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
GRANT SELECT, INSERT, UPDATE ON "pay_periods", "time_entry_changes" TO tably_app;--> statement-breakpoint
REVOKE DELETE ON "pay_periods", "time_entry_changes" FROM tably_app;--> statement-breakpoint
-- An approval goes when the time it approved is edited; it never changes.
GRANT SELECT, INSERT, DELETE ON "timesheet_approvals" TO tably_app;--> statement-breakpoint
REVOKE UPDATE ON "timesheet_approvals" FROM tably_app;--> statement-breakpoint

-- Is this trading day inside a pay period that is no longer open (approved, exported or posted)?
CREATE FUNCTION time_locked(p_business uuid, p_day date) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM pay_periods
      WHERE business_id = p_business AND status <> 'open' AND p_day BETWEEN starts_on AND ends_on
    )
  $$;--> statement-breakpoint

-- A time entry changes in two ways only: its clock out, once (the clock), or as an applied edit named by the
-- transaction (app.time_change = the change's id), which may move the clock times, the job role and the trading day.
-- Nothing changes inside an approved pay period.
CREATE OR REPLACE FUNCTION time_entries_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    edit uuid := nullif(current_setting('app.time_change', true), '')::uuid;
    movable text[] := ARRAY['clocked_in_at', 'clocked_out_at', 'job_role_id', 'trading_day'];
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF time_locked(NEW.business_id, NEW.trading_day) THEN
        RAISE EXCEPTION 'TIMESHEET_LOCKED: that day is in an approved pay period' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' THEN
      IF time_locked(OLD.business_id, OLD.trading_day) OR time_locked(NEW.business_id, NEW.trading_day) THEN
        RAISE EXCEPTION 'TIMESHEET_LOCKED: that day is in an approved pay period' USING ERRCODE = 'check_violation';
      END IF;
      IF OLD.clocked_out_at IS NULL AND NEW.clocked_out_at IS NOT NULL
         AND (to_jsonb(NEW) - 'clocked_out_at') = (to_jsonb(OLD) - 'clocked_out_at') THEN
        RETURN NEW;
      END IF;
      IF edit IS NOT NULL
         AND EXISTS (SELECT 1 FROM time_entry_changes c WHERE c.id = edit AND c.entry_id = NEW.id AND c.status = 'applied')
         AND (to_jsonb(NEW) - movable) = (to_jsonb(OLD) - movable) THEN
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'a time entry is only ever clocked out or edited with a reason, never otherwise changed or deleted'
      USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint
DROP TRIGGER time_entries_guard ON "time_entries";--> statement-breakpoint
CREATE TRIGGER time_entries_guard BEFORE INSERT OR UPDATE OR DELETE ON "time_entries"
  FOR EACH ROW EXECUTE FUNCTION time_entries_guard();--> statement-breakpoint

CREATE OR REPLACE FUNCTION time_breaks_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    edit uuid := nullif(current_setting('app.time_change', true), '')::uuid;
    entry_id_ uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.entry_id ELSE NEW.entry_id END;
    locked boolean;
  BEGIN
    SELECT time_locked(e.business_id, e.trading_day) INTO locked FROM time_entries e WHERE e.id = entry_id_;
    IF locked THEN
      RAISE EXCEPTION 'TIMESHEET_LOCKED: that day is in an approved pay period' USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'INSERT' THEN
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' THEN
      IF OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL
         AND (to_jsonb(NEW) - 'ended_at') = (to_jsonb(OLD) - 'ended_at') THEN
        RETURN NEW;
      END IF;
      IF edit IS NOT NULL
         AND EXISTS (SELECT 1 FROM time_entry_changes c WHERE c.id = edit AND c.entry_id = NEW.entry_id AND c.status = 'applied')
         AND (to_jsonb(NEW) - ARRAY['started_at', 'ended_at', 'paid']) = (to_jsonb(OLD) - ARRAY['started_at', 'ended_at', 'paid']) THEN
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'a break is only ever ended or edited with a reason, never otherwise changed or deleted'
      USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint
DROP TRIGGER time_breaks_guard ON "time_breaks";--> statement-breakpoint
CREATE TRIGGER time_breaks_guard BEFORE INSERT OR UPDATE OR DELETE ON "time_breaks"
  FOR EACH ROW EXECUTE FUNCTION time_breaks_guard();--> statement-breakpoint

-- An edit is written once; afterwards only its decision, once (pending to applied or rejected). Never deleted, never
-- made inside an approved pay period.
CREATE FUNCTION time_entry_changes_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    decision text[] := ARRAY['status', 'decided_by_name', 'decided_at', 'reject_reason'];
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
CREATE TRIGGER time_entry_changes_guard BEFORE INSERT OR UPDATE OR DELETE ON "time_entry_changes"
  FOR EACH ROW EXECUTE FUNCTION time_entry_changes_guard();--> statement-breakpoint

-- A pay period moves forward only (open, approved, exported, posted); its dates change only while open.
CREATE FUNCTION pay_periods_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    rank_old int;
    rank_new int;
  BEGIN
    IF TG_OP = 'UPDATE' THEN
      rank_old := array_position(ARRAY['open', 'approved', 'exported', 'posted'], OLD.status);
      rank_new := array_position(ARRAY['open', 'approved', 'exported', 'posted'], NEW.status);
      IF rank_new >= rank_old AND (OLD.status = 'open' OR (
           (to_jsonb(NEW) - ARRAY['status']) = (to_jsonb(OLD) - ARRAY['status']))) THEN
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'a pay period only moves forward, and changes its dates only while open'
      USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER pay_periods_guard BEFORE UPDATE OR DELETE ON "pay_periods"
  FOR EACH ROW EXECUTE FUNCTION pay_periods_guard();--> statement-breakpoint

-- Timesheet approvals come and go only while their pay period is open.
CREATE FUNCTION timesheet_approvals_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    period_ uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.pay_period_id ELSE NEW.pay_period_id END;
  BEGIN
    IF EXISTS (SELECT 1 FROM pay_periods p WHERE p.id = period_ AND p.status <> 'open') THEN
      RAISE EXCEPTION 'TIMESHEET_LOCKED: the pay period is approved' USING ERRCODE = 'check_violation';
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END
  $$;--> statement-breakpoint
CREATE TRIGGER timesheet_approvals_guard BEFORE INSERT OR DELETE ON "timesheet_approvals"
  FOR EACH ROW EXECUTE FUNCTION timesheet_approvals_guard();--> statement-breakpoint

-- New permission: approving time. Managers and owners have it by default (the seed writes system roles again).
UPDATE roles SET permissions = array_append(permissions, 'time:approve')
  WHERE is_system AND key IN ('owner', 'manager') AND NOT ('time:approve' = ANY (permissions));
