-- Row-level security for the inventory catalogue (same policy as every tenant table).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_items', 'stock_item_units', 'suppliers', 'supplier_items']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id())',
      t
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO tably_app', t);
  END LOOP;
END
$$;
--> statement-breakpoint
-- Accounts for inventory (phase 4): the ones the starter chart already had (1100, 1200, 1210, 2300, 3000, 5000, 5010,
-- 5100) are added when a business's chart lacks them, plus the new ones: 1220 Inventory - packaging, 5020 Cost of
-- sales - packaging, 6300 Cleaning and supplies. Added to every business that already has a chart (it has 1000).
INSERT INTO "accounts" ("org_id", "business_id", "code", "name", "type", "currency")
SELECT a."org_id", a."business_id", v."code", v."name", v."type"::account_type, a."currency"
FROM "accounts" a
CROSS JOIN (VALUES
  ('1100', 'Bank checking account', 'asset'),
  ('1200', 'Inventory - food', 'asset'),
  ('1210', 'Inventory - beverage', 'asset'),
  ('1220', 'Inventory - packaging', 'asset'),
  ('2300', 'Accounts payable', 'liability'),
  ('3000', 'Owner''s equity', 'equity'),
  ('5000', 'Cost of sales - food', 'expense'),
  ('5010', 'Cost of sales - beverage', 'expense'),
  ('5020', 'Cost of sales - packaging', 'expense'),
  ('5100', 'Waste and spoilage', 'expense'),
  ('6300', 'Cleaning and supplies', 'expense')
) AS v("code", "name", "type")
WHERE a."code" = '1000'
ON CONFLICT ("business_id", "code") DO NOTHING;
