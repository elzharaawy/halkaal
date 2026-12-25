-- Accounts for drawer cash: cash put in from the safe or bank (1020), drawer over/short at close (6100)
-- and paid outs (6200). Added to every business that already has a chart (the starter chart has 1000).
INSERT INTO "accounts" ("org_id", "business_id", "code", "name", "type", "currency")
SELECT a."org_id", a."business_id", v."code", v."name", v."type"::account_type, a."currency"
FROM "accounts" a
CROSS JOIN (VALUES
  ('1020', 'Cash in transit', 'asset'),
  ('6100', 'Cash over/short', 'expense'),
  ('6200', 'Paid outs', 'expense')
) AS v("code", "name", "type")
WHERE a."code" = '1000'
ON CONFLICT ("business_id", "code") DO NOTHING;
