-- Tably is US-dollar only with sales tax added on top of menu prices. Remove the tax-inclusive (VAT) mode
-- and the per-business locale, and move all existing data to USD and one 8.875% sales tax.
UPDATE "businesses" SET "currency" = 'USD', "country_code" = 'US';--> statement-breakpoint
UPDATE "accounts" SET "currency" = 'USD';--> statement-breakpoint
UPDATE "journal_entries" SET "currency" = 'USD';--> statement-breakpoint
UPDATE "orders" SET "currency" = 'USD';--> statement-breakpoint
UPDATE "menu_items" mi SET "tax_category_id" = std."id" FROM "tax_categories" old JOIN "tax_categories" std ON std."business_id" = old."business_id" AND std."name" = 'Standard 20%' WHERE mi."tax_category_id" = old."id" AND old."name" <> 'Standard 20%';--> statement-breakpoint
DELETE FROM "tax_categories" t WHERE t."name" IN ('Reduced 5%', 'Zero 0%') AND NOT EXISTS (SELECT 1 FROM "menu_items" mi WHERE mi."tax_category_id" = t."id");--> statement-breakpoint
UPDATE "tax_categories" SET "name" = 'Sales tax', "rate_ppm" = 88750 WHERE "name" = 'Standard 20%';--> statement-breakpoint
UPDATE "accounts" SET "name" = 'Sales tax payable' WHERE "code" = '2100' AND "name" = 'VAT output';--> statement-breakpoint
UPDATE "accounts" SET "name" = 'Bank checking account' WHERE "code" = '1100' AND "name" = 'Bank current account';--> statement-breakpoint
UPDATE "accounts" SET "name" = 'Accounts payable' WHERE "code" = '2300' AND "name" = 'Trade creditors';--> statement-breakpoint
DELETE FROM "accounts" a WHERE a."code" = '1300' AND a."name" = 'VAT input (recoverable)' AND NOT EXISTS (SELECT 1 FROM "journal_lines" l WHERE l."account_id" = a."id");--> statement-breakpoint
ALTER TABLE "businesses" DROP COLUMN "locale";--> statement-breakpoint
ALTER TABLE "businesses" DROP COLUMN "prices_include_tax";--> statement-breakpoint
ALTER TABLE "orders" DROP COLUMN "prices_include_tax";
