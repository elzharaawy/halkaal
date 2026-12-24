-- Photos and what HQ asks a Relay to do with its printers: tenant isolation and what the app may change.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['photos', 'printer_commands']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id())', t);
  END LOOP;
END $$;--> statement-breakpoint
-- A picture never changes (its id is cached for good); one nothing points at any more is deleted.
REVOKE ALL ON "photos", "printer_commands" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "photos" TO tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "printer_commands" TO tably_app;--> statement-breakpoint
GRANT UPDATE ("status", "detail", "finished_at") ON "printer_commands" TO tably_app;--> statement-breakpoint
-- Businesses and photos point at each other, so this one is not in the Drizzle schema.
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_receipt_logo_fk"
  FOREIGN KEY ("receipt_logo_id", "org_id") REFERENCES "photos" ("id", "org_id");
