-- Staff and payroll (phase 6 slice 1): tenant isolation, and pay rates and minimum wages that never change.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['job_roles', 'staff_profiles', 'staff_rates', 'labour_settings', 'minimum_wages']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id())',
      t
    );
  END LOOP;
END
$$;--> statement-breakpoint
-- Job roles are archived, profiles and settings edited; none is deleted.
GRANT SELECT, INSERT, UPDATE ON "job_roles", "staff_profiles", "labour_settings" TO tably_app;--> statement-breakpoint
REVOKE DELETE ON "job_roles", "staff_profiles", "labour_settings" FROM tably_app;--> statement-breakpoint
-- A rate or minimum wage is a version: a change is a new row from a day on.
GRANT SELECT, INSERT ON "staff_rates", "minimum_wages" TO tably_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "staff_rates", "minimum_wages" FROM tably_app;--> statement-breakpoint
CREATE FUNCTION labour_versions_forbid_mutation() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    RAISE EXCEPTION '% rows are versions: add a new one from a later day instead', TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER staff_rates_immutable BEFORE UPDATE OR DELETE ON "staff_rates"
  FOR EACH ROW EXECUTE FUNCTION labour_versions_forbid_mutation();--> statement-breakpoint
CREATE TRIGGER minimum_wages_immutable BEFORE UPDATE OR DELETE ON "minimum_wages"
  FOR EACH ROW EXECUTE FUNCTION labour_versions_forbid_mutation();
