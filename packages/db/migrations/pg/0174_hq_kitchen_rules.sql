-- Taps in HQ's kitchen pages on their way to a Relay. No existing row changes.
ALTER TABLE "hq_kitchen_commands" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "hq_kitchen_commands" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "hq_kitchen_commands"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "hq_kitchen_commands" FROM tably_app;--> statement-breakpoint
-- What was asked does not change; only how it ended is written. Old ones are deleted: the kitchen's own records stay.
GRANT SELECT, INSERT, DELETE ON "hq_kitchen_commands" TO tably_app;--> statement-breakpoint
GRANT UPDATE (status, detail, ended_at) ON "hq_kitchen_commands" TO tably_app;
