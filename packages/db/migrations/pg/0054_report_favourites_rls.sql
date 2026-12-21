-- Row-level security for report favourites (same policy as every tenant table). A star is added or removed, never edited.
ALTER TABLE report_favourites ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE report_favourites FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON report_favourites
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON report_favourites FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON report_favourites TO tably_app;
