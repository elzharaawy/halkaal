-- The inventory accounting method (docs/phase-8-plan.md §9). Every business stays on Recipe, and no movement, level or entry changes.
ALTER TABLE "inventory_method_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "inventory_method_changes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "inventory_method_changes"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "inventory_method_changes" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "inventory_method_changes" TO tably_app;--> statement-breakpoint
ALTER TABLE "inventory_method_change_venues" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "inventory_method_change_venues" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "inventory_method_change_venues"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "inventory_method_change_venues" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "inventory_method_change_venues" TO tably_app;--> statement-breakpoint
CREATE TRIGGER inventory_method_change_venues_immutable BEFORE UPDATE OR DELETE ON inventory_method_change_venues
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint

-- A change is over once, and what was asked for never changes.
CREATE FUNCTION inventory_method_changes_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status <> 'scheduled' OR NEW.status = 'scheduled'
    OR (NEW.business_id, NEW.from_method, NEW.to_method, NEW.first_day, NEW.created_by_name, NEW.created_at)
      IS DISTINCT FROM (OLD.business_id, OLD.from_method, OLD.to_method, OLD.first_day, OLD.created_by_name, OLD.created_at) THEN
    RAISE EXCEPTION 'a change of the inventory method is only ended, once' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER inventory_method_changes_guard BEFORE UPDATE OR DELETE ON inventory_method_changes
  FOR EACH ROW EXECUTE FUNCTION inventory_method_changes_guard();--> statement-breakpoint

-- For the background job: the changes whose last day may be over somewhere (ids only).
CREATE FUNCTION stock_method_change_targets()
  RETURNS TABLE (org_id uuid, business_id uuid, change_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT c.org_id, c.business_id, c.id FROM inventory_method_changes c
    WHERE c.status = 'scheduled' AND c.first_day <= current_date + 1
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION stock_method_change_targets() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION stock_method_change_targets() TO tably_app;--> statement-breakpoint

-- Its own permission, for owners only.
UPDATE roles SET permissions = array_append(permissions, 'inventory:method')
  WHERE is_system AND key = 'owner' AND NOT ('inventory:method' = ANY (permissions));
