-- The second currency on printed bills (docs/phase-9-plan.md §8). No existing row changes but the roles' permissions.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['currency_rates', 'receipt_rates']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id())',
      t
    );
    EXECUTE format('REVOKE ALL ON %I FROM tably_app', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO tably_app', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation()',
      t || '_immutable', t
    );
  END LOOP;
END
$$;--> statement-breakpoint

UPDATE roles SET permissions = array_append(permissions, 'currency:rate')
  WHERE is_system AND key IN ('owner', 'manager') AND NOT ('currency:rate' = ANY (permissions));--> statement-breakpoint
-- The business's own roles: whoever may change the business, and whoever may hire a manager has it to give.
UPDATE roles SET permissions = array_append(permissions, 'currency:rate')
  WHERE NOT is_system AND ('business:manage' = ANY (permissions) OR permissions @> ARRAY['staff:manage', 'orders:void'])
    AND NOT ('currency:rate' = ANY (permissions));
