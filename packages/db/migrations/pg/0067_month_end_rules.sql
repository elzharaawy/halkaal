-- Month end and scheduled reports (phase 5 slice 8): tenant isolation, locked months, and the list of due schedules.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['accounting_periods', 'report_schedules']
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
GRANT SELECT, INSERT, UPDATE ON "accounting_periods" TO tably_app;--> statement-breakpoint
REVOKE DELETE ON "accounting_periods" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "report_schedules" TO tably_app;--> statement-breakpoint

-- The one change a lock allows: being unlocked, once, with who and why.
CREATE FUNCTION accounting_periods_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    v_unlock text[] := ARRAY['unlocked_at', 'unlocked_by_name', 'unlock_reason'];
  BEGIN
    IF TG_OP = 'UPDATE' AND OLD.unlocked_at IS NULL AND NEW.unlocked_at IS NOT NULL
       AND NEW.unlocked_by_name IS NOT NULL AND NEW.unlock_reason IS NOT NULL
       AND (to_jsonb(NEW) - v_unlock) = (to_jsonb(OLD) - v_unlock) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'a period lock is only ever unlocked, never changed or deleted'
      USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER accounting_periods_guard
  BEFORE UPDATE OR DELETE ON "accounting_periods"
  FOR EACH ROW EXECUTE FUNCTION accounting_periods_guard();--> statement-breakpoint

-- Nothing posts on or before a business's last locked day (invariant 6). The API moves late sales to the first open
-- day and refuses the rest before it gets here; this holds for everything else that writes the journal. Posting keeps
-- the shared lock until it commits, so locking a month (which takes it exclusively) waits for entries on their way in.
CREATE FUNCTION journal_entries_period_open() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_through date;
  BEGIN
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('books:' || NEW.business_id::text, 0));
    SELECT max((month || '-01')::date + interval '1 month' - interval '1 day')::date INTO v_through
    FROM accounting_periods
    WHERE business_id = NEW.business_id AND unlocked_at IS NULL;
    IF NEW.entry_date <= v_through THEN
      RAISE EXCEPTION 'the books of business % are locked up to %', NEW.business_id, v_through
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION journal_entries_period_open() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER journal_entries_period_open
  BEFORE INSERT ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION journal_entries_period_open();--> statement-breakpoint

-- The schedule job runs before any tenant is known: ids of what is due, nothing else.
CREATE FUNCTION report_schedule_targets(p_now timestamptz)
  RETURNS TABLE (org_id uuid, id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT s.org_id, s.id FROM report_schedules s WHERE s.next_run_at <= p_now ORDER BY s.next_run_at, s.id
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION report_schedule_targets(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION report_schedule_targets(timestamptz) TO tably_app;
