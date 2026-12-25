-- Currency, locale and "prices include tax" become per-business settings (default USD, tax on top).
-- Tax rates move from basis points to parts per million so rates like 8.875% are exact.
-- Existing data keeps its meaning: UK/GBP businesses stay VAT-inclusive.
ALTER TABLE "accounts" ALTER COLUMN "currency" SET DEFAULT 'USD';--> statement-breakpoint
ALTER TABLE "businesses" ALTER COLUMN "country_code" SET DEFAULT 'US';--> statement-breakpoint
ALTER TABLE "businesses" ALTER COLUMN "currency" SET DEFAULT 'USD';--> statement-breakpoint
ALTER TABLE "journal_entries" ALTER COLUMN "currency" SET DEFAULT 'USD';--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "locale" text DEFAULT 'en-US' NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "prices_include_tax" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "businesses" SET "locale" = 'en-GB', "prices_include_tax" = true WHERE "country_code" = 'GB';--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "currency" text DEFAULT 'USD' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "prices_include_tax" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "orders" o SET "currency" = b."currency", "prices_include_tax" = b."prices_include_tax" FROM "businesses" b WHERE b."id" = o."business_id";--> statement-breakpoint
ALTER TABLE "tax_categories" ADD COLUMN "rate_ppm" integer;--> statement-breakpoint
UPDATE "tax_categories" SET "rate_ppm" = "rate_bps" * 100;--> statement-breakpoint
ALTER TABLE "tax_categories" ALTER COLUMN "rate_ppm" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "tax_categories" ADD CONSTRAINT "tax_categories_rate_ppm_range" CHECK ("tax_categories"."rate_ppm" between 0 and 1000000);--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "tax_rate_ppm" integer;--> statement-breakpoint
UPDATE "order_lines" SET "tax_rate_ppm" = "vat_rate_bps" * 100;--> statement-breakpoint
ALTER TABLE "order_lines" ALTER COLUMN "tax_rate_ppm" SET NOT NULL;
