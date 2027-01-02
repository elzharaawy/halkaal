-- Row-level security for recipes (same policy as every tenant table). Recipes are versions: insert-only.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['recipes', 'recipe_lines']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id())',
      t
    );
    EXECUTE format('REVOKE ALL ON %I FROM tably_app', t);
  END LOOP;
END
$$;
--> statement-breakpoint
GRANT SELECT, INSERT ON "recipes" TO tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "recipe_lines" TO tably_app;--> statement-breakpoint
CREATE FUNCTION recipes_forbid_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'recipes are versions: save a new version instead of changing one'
    USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER recipes_immutable
  BEFORE UPDATE OR DELETE ON recipes
  FOR EACH ROW EXECUTE FUNCTION recipes_forbid_mutation();--> statement-breakpoint
CREATE TRIGGER recipe_lines_immutable
  BEFORE UPDATE OR DELETE ON recipe_lines
  FOR EACH ROW EXECUTE FUNCTION recipes_forbid_mutation();
