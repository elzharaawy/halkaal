-- Clock in / out (phase 6 slice 2): tenant isolation, and time that is only ever closed, never rewritten.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['time_entries', 'time_breaks']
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
GRANT SELECT, INSERT, UPDATE ON "time_entries", "time_breaks" TO tably_app;--> statement-breakpoint
REVOKE DELETE ON "time_entries", "time_breaks" FROM tably_app;--> statement-breakpoint

-- The one change a time entry allows is its clock out, once; a break, its end, once. Corrections are changes with a
-- reason (slice 4), kept apart.
CREATE FUNCTION time_entries_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF TG_OP = 'UPDATE' AND OLD.clocked_out_at IS NULL AND NEW.clocked_out_at IS NOT NULL
       AND (to_jsonb(NEW) - 'clocked_out_at') = (to_jsonb(OLD) - 'clocked_out_at') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'a time entry is only ever clocked out, never changed or deleted'
      USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER time_entries_guard BEFORE UPDATE OR DELETE ON "time_entries"
  FOR EACH ROW EXECUTE FUNCTION time_entries_guard();--> statement-breakpoint
CREATE FUNCTION time_breaks_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF TG_OP = 'UPDATE' AND OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL
       AND (to_jsonb(NEW) - 'ended_at') = (to_jsonb(OLD) - 'ended_at') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'a break is only ever ended, never changed or deleted'
      USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER time_breaks_guard BEFORE UPDATE OR DELETE ON "time_breaks"
  FOR EACH ROW EXECUTE FUNCTION time_breaks_guard();
