-- Row-level security for quarantined Relay events (same policy as every tenant table). They are fixed and
-- replayed (status moves to 'replayed'), never deleted.
ALTER TABLE "sync_quarantine" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "sync_quarantine" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "sync_quarantine"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "sync_quarantine" TO tably_app;--> statement-breakpoint
REVOKE DELETE ON "sync_quarantine" FROM tably_app;
