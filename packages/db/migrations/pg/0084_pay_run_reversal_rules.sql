-- Reversing a posted pay run (phase 6, after slice 7): the run stays on record as 'reversed' with who, why and the day
-- of the reversing entries; nothing more is added to it; and its pay period may go back to open (timesheets editable
-- again) once no live run is left on it, so a corrected run can be made.

CREATE OR REPLACE FUNCTION pay_runs_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    rank_old int;
    rank_new int;
    v_post text[] := ARRAY['status', 'posted_by_name', 'posted_at'];
    v_reverse text[] := ARRAY['status', 'reversed_by_name', 'reversed_at', 'reversal_reason', 'reversal_date'];
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'a pay run is never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- Posted to reversed, once: only the reversal columns change.
    IF OLD.status = 'posted' AND NEW.status = 'reversed'
       AND (to_jsonb(NEW) - v_reverse) = (to_jsonb(OLD) - v_reverse) THEN
      RETURN NEW;
    END IF;
    rank_old := array_position(ARRAY['exported', 'imported', 'posted'], OLD.status);
    rank_new := array_position(ARRAY['exported', 'imported', 'posted'], NEW.status);
    IF OLD.status IN ('posted', 'reversed') OR rank_new IS NULL OR rank_new < rank_old
       OR (to_jsonb(NEW) - v_post) <> (to_jsonb(OLD) - v_post) THEN
      RAISE EXCEPTION 'a pay run only moves forward, and a posted one changes only by being reversed'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END
  $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION pay_run_rows_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    run uuid;
  BEGIN
    IF TG_OP <> 'INSERT' THEN
      RAISE EXCEPTION '% rows are never changed or deleted', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_TABLE_NAME = 'pay_run_results' THEN
      SELECT pay_run_id INTO run FROM pay_run_imports WHERE id = NEW.import_id;
    ELSE
      run := NEW.pay_run_id;
    END IF;
    IF EXISTS (SELECT 1 FROM pay_runs WHERE id = run AND status IN ('posted', 'reversed')) THEN
      RAISE EXCEPTION 'PAY_RUN_POSTED: the pay run is in the books' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END
  $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION pay_periods_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    rank_old int;
    rank_new int;
    v_reopen text[] := ARRAY['status', 'approved_at', 'approved_by_name'];
  BEGIN
    IF TG_OP = 'UPDATE' THEN
      rank_old := array_position(ARRAY['open', 'approved', 'exported', 'posted'], OLD.status);
      rank_new := array_position(ARRAY['open', 'approved', 'exported', 'posted'], NEW.status);
      IF rank_new >= rank_old AND (OLD.status = 'open' OR (
           (to_jsonb(NEW) - ARRAY['status']) = (to_jsonb(OLD) - ARRAY['status']))) THEN
        RETURN NEW;
      END IF;
      -- A posted period opens again once its pay run is reversed (no live run left).
      IF OLD.status = 'posted' AND NEW.status = 'open'
         AND NEW.approved_at IS NULL AND NEW.approved_by_name IS NULL
         AND (to_jsonb(NEW) - v_reopen) = (to_jsonb(OLD) - v_reopen)
         AND EXISTS (SELECT 1 FROM pay_runs WHERE pay_period_id = OLD.id AND status = 'reversed')
         AND NOT EXISTS (SELECT 1 FROM pay_runs WHERE pay_period_id = OLD.id AND status <> 'reversed') THEN
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'a pay period only moves forward (or opens again when its pay run is reversed), and changes its dates only while open'
      USING ERRCODE = 'insufficient_privilege';
  END
  $$;
