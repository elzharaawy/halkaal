-- How the areas of a floor are drawn (docs/kitchen-terminal-plan.md, part 2). Nothing existing changes: an area without a row is plain.
ALTER TABLE "floor_rooms" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "floor_rooms" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "floor_rooms"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "floor_rooms" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "floor_rooms" TO tably_app;
