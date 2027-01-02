-- Staff discounts: tenant isolation for the list, which is ended and never deleted, the account they are posted to and the
-- permission to give more than staff may.
ALTER TABLE "discounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "discounts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "discounts"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "discounts" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "discounts" TO tably_app;--> statement-breakpoint
INSERT INTO "accounts" ("org_id", "business_id", "code", "name", "type", "currency")
SELECT a."org_id", a."business_id", '4900', 'Discounts given', 'revenue', a."currency"
FROM "accounts" a
WHERE a."code" = '1000'
ON CONFLICT ("business_id", "code") DO NOTHING;--> statement-breakpoint
-- Managers and owners have it by default (the seed writes system roles again).
UPDATE roles SET permissions = array_append(permissions, 'orders:discount')
  WHERE is_system AND key IN ('owner', 'manager') AND NOT ('orders:discount' = ANY (permissions));
