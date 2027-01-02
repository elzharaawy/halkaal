-- Row-level security for the menu tables (same policy as every tenant table).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'tax_categories', 'kitchen_stations', 'menu_categories', 'menu_items',
    'item_location_overrides', 'modifier_groups', 'modifier_options', 'item_modifier_groups'
  ]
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
