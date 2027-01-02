-- The business's own stock categories (docs/phase-8-plan.md §5). Same policy as every tenant table; there is no delete, and
-- the history is insert-only.
ALTER TABLE "stock_categories" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stock_categories" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "stock_categories"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "stock_categories" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "stock_categories" TO tably_app;--> statement-breakpoint
ALTER TABLE "stock_category_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stock_category_changes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "stock_category_changes"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "stock_category_changes" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "stock_category_changes" TO tably_app;--> statement-breakpoint
CREATE TRIGGER stock_category_changes_immutable BEFORE UPDATE OR DELETE ON stock_category_changes
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint

-- One category per different text the items carry (blanks at the ends and doubled ones dropped, case ignored, the spelling
-- most items use), and every item points at its own. No quantity, value or entry is touched, and the old text stays where
-- it is. It fails as a whole if an item with a text would be left without its category. A second run finds nothing to do.
DO $$
DECLARE
  missed integer;
BEGIN
  -- A role that may not see every organisation gets an error here instead of quietly doing nothing.
  SET LOCAL row_security = off;
  WITH texts AS (
    SELECT org_id, business_id, regexp_replace(btrim(own_category, E' \t\r\n'), '\s+', ' ', 'g') AS name
      FROM stock_items WHERE category_id IS NULL AND own_category ~ '\S'
  ), spellings AS (
    SELECT org_id, business_id, name, count(*) AS n FROM texts GROUP BY 1, 2, 3
  )
  INSERT INTO stock_categories (org_id, business_id, name)
    SELECT DISTINCT ON (business_id, lower(name)) org_id, business_id, name
      FROM spellings ORDER BY business_id, lower(name), n DESC, name COLLATE "C"
    ON CONFLICT DO NOTHING;
  UPDATE stock_items i SET category_id = c.id
    FROM stock_categories c
    WHERE i.category_id IS NULL AND i.own_category ~ '\S' AND c.business_id = i.business_id
      AND lower(c.name) = lower(regexp_replace(btrim(i.own_category, E' \t\r\n'), '\s+', ' ', 'g'));
  SELECT count(*) INTO missed FROM stock_items i
    LEFT JOIN stock_categories c ON c.id = i.category_id
    WHERE i.own_category ~ '\S' AND c.id IS NULL;
  IF missed > 0 THEN
    RAISE EXCEPTION '% stock items would lose their category', missed;
  END IF;
  SET LOCAL row_security = on;
END
$$;--> statement-breakpoint

-- Its own permission: owners, managers, and the roles owners made themselves that may already change stock items.
UPDATE roles SET permissions = array_append(permissions, 'inventory:categories')
  WHERE (is_system AND key IN ('owner', 'manager') OR NOT is_system AND 'inventory:manage' = ANY (permissions))
    AND NOT ('inventory:categories' = ANY (permissions));
