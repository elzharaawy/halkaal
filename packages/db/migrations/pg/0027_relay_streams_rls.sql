-- Row-level security for the Relay event streams (same policy as every tenant table). The cloud moves
-- last_seq forward as it applies a Relay's events; rows are never deleted.
ALTER TABLE "relay_streams" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "relay_streams" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "relay_streams"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "relay_streams" TO tably_app;--> statement-breakpoint
REVOKE DELETE ON "relay_streams" FROM tably_app;
