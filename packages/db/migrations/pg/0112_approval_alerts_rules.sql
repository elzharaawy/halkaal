-- Alerts about refused offline PINs: tenant isolation, and a record that only ever gets "seen by", once.
ALTER TABLE "approval_alerts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "approval_alerts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "approval_alerts"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "approval_alerts" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "approval_alerts" TO tably_app;--> statement-breakpoint
GRANT UPDATE ("seen_at", "seen_by_name") ON "approval_alerts" TO tably_app;--> statement-breakpoint
CREATE FUNCTION approval_alerts_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF TG_OP = 'UPDATE' AND OLD.seen_at IS NULL AND NEW.seen_at IS NOT NULL
      AND to_jsonb(NEW) - 'seen_at' - 'seen_by_name' = to_jsonb(OLD) - 'seen_at' - 'seen_by_name'
    THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'approval_alerts rows only take who saw them, once'
      USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER approval_alerts_guard BEFORE UPDATE OR DELETE ON "approval_alerts"
  FOR EACH ROW EXECUTE FUNCTION approval_alerts_guard();
