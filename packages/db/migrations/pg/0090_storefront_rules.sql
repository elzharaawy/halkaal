-- The online storefront (phase 7 slice 3, docs/phase-7-plan.md §6, §11). Both tables are tenant tables like every other.
ALTER TABLE "storefronts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "storefronts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "storefronts"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
ALTER TABLE "storefront_hours" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "storefront_hours" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "storefront_hours"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
-- Storefronts are never deleted (unpublished instead); their hours are replaced as a whole.
GRANT SELECT, INSERT, UPDATE ON "storefronts" TO tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "storefront_hours" TO tably_app;--> statement-breakpoint

-- The public API's only cross-tenant read: a published storefront's ids from its address, before the tenant is known.
-- Unpublished and unknown addresses both give no row. Everything after runs inside withTenant.
CREATE FUNCTION public_storefront_by_slug(p_slug text)
  RETURNS TABLE (org_id uuid, business_id uuid, location_id uuid, storefront_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT s.org_id, s.business_id, s.location_id, s.id FROM storefronts s
    WHERE s.slug = p_slug AND s.published
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public_storefront_by_slug(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public_storefront_by_slug(text) TO tably_app;
