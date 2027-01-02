-- Where opening stock comes from, from now on: first counts and stock on hand when an item is added. Entries already
-- posted to 3000 Owner's equity stay as they are. Added to every business that has a chart (it has 1000). An equity
-- account 3900 of the business's own is kept, name and all, and used (archived ones come back: Tably posts to it).
INSERT INTO "accounts" ("org_id", "business_id", "code", "name", "type", "currency")
SELECT a."org_id", a."business_id", '3900', 'Opening Balance Equity', 'equity', a."currency"
FROM "accounts" a
WHERE a."code" = '1000'
ON CONFLICT ("business_id", "code") DO UPDATE SET "is_active" = true WHERE "accounts"."type" = 'equity';
