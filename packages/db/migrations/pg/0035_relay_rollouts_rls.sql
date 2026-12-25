-- Relay update rollout (plan §10): one row per organisation, isolated like every tenant table. HQ creates it on its
-- first change and updates it after; nothing deletes it.
ALTER TABLE "relay_rollouts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "relay_rollouts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "relay_rollouts"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "relay_rollouts" TO tably_app;--> statement-breakpoint
REVOKE DELETE ON "relay_rollouts" FROM tably_app;
