-- Storage places inside a venue (docs/phase-8-plan.md §6): quantities per place, value per venue.
ALTER TABLE "storage_places" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "storage_places" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "storage_places"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "storage_places" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "storage_places" TO tably_app;--> statement-breakpoint
ALTER TABLE "station_places" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "station_places" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "station_places"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "station_places" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "station_places" TO tably_app;--> statement-breakpoint
ALTER TABLE "storage_place_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "storage_place_changes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "storage_place_changes"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "storage_place_changes" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "storage_place_changes" TO tably_app;--> statement-breakpoint
CREATE TRIGGER storage_place_changes_immutable BEFORE UPDATE OR DELETE ON storage_place_changes
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint
ALTER TABLE "stock_place_levels" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stock_place_levels" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "stock_place_levels"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "stock_place_levels" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "stock_place_levels" TO tably_app;--> statement-breakpoint
ALTER TABLE "stock_place_moves" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stock_place_moves" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "stock_place_moves"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "stock_place_moves" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "stock_place_moves" TO tably_app;--> statement-breakpoint
CREATE TRIGGER stock_place_moves_immutable BEFORE UPDATE OR DELETE ON stock_place_moves
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint
ALTER TABLE "stock_place_move_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stock_place_move_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "stock_place_move_lines"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "stock_place_move_lines" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "stock_place_move_lines" TO tably_app;--> statement-breakpoint
CREATE TRIGGER stock_place_move_lines_immutable BEFORE UPDATE OR DELETE ON stock_place_move_lines
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint

-- Every venue has a "Main store", whoever makes the venue.
CREATE FUNCTION location_main_store() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.kind = 'venue' THEN
    INSERT INTO storage_places (org_id, business_id, location_id, name, kind, is_receiving, is_sales_default)
      VALUES (NEW.org_id, NEW.business_id, NEW.id, 'Main store', 'store', true, true);
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE TRIGGER locations_main_store AFTER INSERT ON locations
  FOR EACH ROW EXECUTE FUNCTION location_main_store();--> statement-breakpoint

-- A movement that names no place (the API before places) is of the place where deliveries arrive, and every movement is added to
-- what its place holds, in the same statement: no code can write one and forget the other.
CREATE FUNCTION stock_movement_place() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.place_id IS NULL THEN
    SELECT id INTO NEW.place_id FROM storage_places WHERE location_id = NEW.location_id AND is_receiving;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE FUNCTION stock_movement_to_place() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO stock_place_levels AS l (org_id, business_id, location_id, place_id, stock_item_id, qty_milli)
    VALUES (NEW.org_id, NEW.business_id, NEW.location_id, NEW.place_id, NEW.stock_item_id, NEW.qty_milli)
    ON CONFLICT (place_id, stock_item_id)
    DO UPDATE SET qty_milli = l.qty_milli + EXCLUDED.qty_milli, updated_at = now();
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE TRIGGER stock_movements_place BEFORE INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION stock_movement_place();--> statement-breakpoint
CREATE TRIGGER stock_movements_to_place AFTER INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION stock_movement_to_place();--> statement-breakpoint

-- Today's stock is in "Main store". The one UPDATE below writes place_id on the insert-only movements and nothing else; the whole
-- migration fails if any quantity or value of an item at a venue is not what it was.
DO $$
DECLARE
  wrong integer;
BEGIN
  -- A role that may not see every organisation gets an error here instead of quietly doing nothing.
  SET LOCAL row_security = off;
  DROP TABLE IF EXISTS places_before;
  CREATE TEMP TABLE places_before ON COMMIT DROP AS
    SELECT location_id, stock_item_id, count(*) AS n, sum(qty_milli) AS qty, sum(value_minor) AS value
      FROM stock_movements GROUP BY 1, 2;

  INSERT INTO storage_places (org_id, business_id, location_id, name, kind, is_receiving, is_sales_default)
    SELECT l.org_id, l.business_id, l.id, 'Main store', 'store', true, true FROM locations l
      WHERE (l.kind = 'venue' OR EXISTS (SELECT 1 FROM stock_movements m WHERE m.location_id = l.id))
        AND NOT EXISTS (SELECT 1 FROM storage_places p WHERE p.location_id = l.id);

  ALTER TABLE stock_movements DISABLE TRIGGER stock_movements_immutable;
  UPDATE stock_movements m SET place_id = p.id
    FROM storage_places p WHERE p.location_id = m.location_id AND p.is_receiving AND m.place_id IS NULL;
  ALTER TABLE stock_movements ENABLE TRIGGER stock_movements_immutable;

  INSERT INTO stock_place_levels (org_id, business_id, location_id, place_id, stock_item_id, qty_milli)
    SELECT org_id, business_id, location_id, place_id, stock_item_id, sum(qty_milli)
      FROM stock_movements GROUP BY 1, 2, 3, 4, 5;
  UPDATE stock_counts c SET place_id = p.id FROM storage_places p
    WHERE p.location_id = c.location_id AND p.is_receiving AND c.kind = 'regular' AND c.status <> 'posted';

  SELECT count(*) INTO wrong FROM places_before b
    FULL JOIN (SELECT location_id, stock_item_id, count(*) AS n, sum(qty_milli) AS qty, sum(value_minor) AS value
                 FROM stock_movements GROUP BY 1, 2) a USING (location_id, stock_item_id)
    WHERE (a.n, a.qty, a.value) IS DISTINCT FROM (b.n, b.qty, b.value);
  IF wrong > 0 THEN RAISE EXCEPTION '% stock items changed while they got their place', wrong; END IF;
  SELECT count(*) INTO wrong FROM stock_levels v
    FULL JOIN (SELECT location_id, stock_item_id, sum(qty_milli) AS qty FROM stock_place_levels GROUP BY 1, 2) p
      USING (location_id, stock_item_id)
    WHERE coalesce(v.qty_milli, 0) <> coalesce(p.qty, 0);
  IF wrong > 0 THEN RAISE EXCEPTION '% stock items: the places do not add up to the venue', wrong; END IF;
  SET LOCAL row_security = on;
END
$$;--> statement-breakpoint
ALTER TABLE stock_movements ALTER COLUMN place_id SET NOT NULL;--> statement-breakpoint

-- Its own permission: owners, managers, and the roles owners made themselves that may already change stock items.
UPDATE roles SET permissions = array_append(permissions, 'inventory:places')
  WHERE (is_system AND key IN ('owner', 'manager') OR NOT is_system AND 'inventory:manage' = ANY (permissions))
    AND NOT ('inventory:places' = ANY (permissions));
