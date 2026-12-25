-- Customers and guest credit: tenant isolation, entries that never change, the two accounts and the permissions.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['customers', 'guest_accounts', 'guest_credit_entries']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id())',
      t
    );
    EXECUTE format('REVOKE ALL ON %I FROM tably_app', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO tably_app', t);
  END LOOP;
END
$$;--> statement-breakpoint
-- A payment or write-off is undone, never edited (the bank records' rule).
CREATE TRIGGER guest_credit_entries_guard BEFORE UPDATE OR DELETE ON "guest_credit_entries"
  FOR EACH ROW EXECUTE FUNCTION bank_records_guard();--> statement-breakpoint
-- An account only Tably posts to, and the expense a debt given up goes to. A code a business already uses for something
-- else is left as it is.
INSERT INTO "accounts" ("org_id", "business_id", "code", "name", "type", "currency", "is_system")
SELECT a."org_id", a."business_id", n.code, n.name, n.type::account_type, a."currency", n.is_system
FROM "accounts" a
CROSS JOIN (VALUES
  ('1050', 'Owed by guests', 'asset', true),
  ('6600', 'Guest credit written off', 'expense', false)
) AS n(code, name, type, is_system)
WHERE a."code" = '1000'
ON CONFLICT ("business_id", "code") DO NOTHING;--> statement-breakpoint
-- Managers and owners look after customers; only owners give up on a debt (the seed writes system roles again).
UPDATE roles SET permissions = array_append(permissions, 'customers:manage')
  WHERE is_system AND key IN ('owner', 'manager') AND NOT ('customers:manage' = ANY (permissions));--> statement-breakpoint
UPDATE roles SET permissions = array_append(permissions, 'customers:write_off')
  WHERE is_system AND key = 'owner' AND NOT ('customers:write_off' = ANY (permissions));
