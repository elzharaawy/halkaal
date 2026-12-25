-- Everyday expense categories for businesses that already have a chart (it has 1000); new ones get them from the
-- starter chart. A category is left out when the business already has an expense account for the same thing, whatever
-- its code or name ("Rent & rates", "Electricity and utilities"); when the usual code is taken by something else, the
-- next free one from 6560 to 6599 is used.
DO $$
DECLARE
  biz record;
  cat record;
  new_code text;
BEGIN
  FOR biz IN SELECT org_id, business_id, currency FROM accounts WHERE code = '1000'
  LOOP
    FOR cat IN
      SELECT * FROM (VALUES
        ('6300', 'Cleaning and supplies', '\mclean'),
        ('6500', 'Rent', '\m(rent|lease)\M'),
        ('6510', 'Utilities', '\m(utilit|electric)'),
        ('6520', 'Repairs and maintenance', '\m(repair|maintenance)'),
        ('6530', 'Marketing and advertising', '\m(marketing|advertis)'),
        ('6540', 'Transport and delivery', '\m(transport|vehicle)'),
        ('6550', 'Licenses and permits', '\m(licen[cs]e|permit)')
      ) AS v(code, name, same)
    LOOP
      CONTINUE WHEN EXISTS (
        SELECT 1 FROM accounts
        WHERE business_id = biz.business_id AND type = 'expense' AND code !~ '^5' AND name ~* cat.same
      );
      SELECT c INTO new_code FROM (
        SELECT cat.code AS c, 0 AS n
        UNION ALL
        SELECT g::text, g FROM generate_series(6560, 6599) AS g
      ) codes
      WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE business_id = biz.business_id AND code = codes.c)
      ORDER BY n
      LIMIT 1;
      CONTINUE WHEN new_code IS NULL;
      INSERT INTO accounts (org_id, business_id, code, name, type, currency)
      VALUES (biz.org_id, biz.business_id, new_code, cat.name, 'expense', biz.currency);
    END LOOP;
  END LOOP;
END
$$;--> statement-breakpoint
-- What the ingredients of items given free cost: kept apart from the cost of sales and from waste.
INSERT INTO "accounts" ("org_id", "business_id", "code", "name", "type", "currency")
SELECT a."org_id", a."business_id", '5110', 'Complimentary items', 'expense', a."currency"
FROM "accounts" a
WHERE a."code" = '1000'
ON CONFLICT ("business_id", "code") DO NOTHING;
