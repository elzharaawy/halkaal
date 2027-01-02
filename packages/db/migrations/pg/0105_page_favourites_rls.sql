-- Row-level security for sidebar favourites (same policy as every tenant table). A star is added or removed, never edited.
ALTER TABLE page_favourites ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE page_favourites FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON page_favourites
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON page_favourites FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON page_favourites TO tably_app;
