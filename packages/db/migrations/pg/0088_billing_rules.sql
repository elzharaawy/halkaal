-- Subscription billing (phase 7 slice 2, docs/phase-7-plan.md §6, §11).
-- processor_events: global and insert-only. Every webhook event id once, with what it did; a replay changes nothing.
REVOKE UPDATE, DELETE ON "processor_events" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "processor_events" TO tably_app;--> statement-breakpoint
CREATE OR REPLACE FUNCTION processor_events_insert_only() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    RAISE EXCEPTION 'processor events are never changed or deleted' USING ERRCODE = 'insufficient_privilege';
  END;
  $$;--> statement-breakpoint
CREATE TRIGGER processor_events_insert_only BEFORE UPDATE OR DELETE ON "processor_events"
  FOR EACH ROW EXECUTE FUNCTION processor_events_insert_only();--> statement-breakpoint

-- subscriptions: the app now writes the processor's state (webhooks) and the customer id (checkout). Still never
-- deleted by the app; the plan and status columns only change through those two routes.
GRANT UPDATE ON "subscriptions" TO tably_app;
