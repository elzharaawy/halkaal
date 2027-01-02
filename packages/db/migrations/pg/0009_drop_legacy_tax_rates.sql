ALTER TABLE "tax_categories" DROP CONSTRAINT "tax_categories_rate_ppm_range";--> statement-breakpoint
ALTER TABLE "tax_categories" DROP CONSTRAINT "tax_categories_rate_range";--> statement-breakpoint
ALTER TABLE "order_lines" DROP COLUMN "vat_rate_bps";--> statement-breakpoint
ALTER TABLE "tax_categories" DROP COLUMN "rate_bps";--> statement-breakpoint
ALTER TABLE "tax_categories" ADD CONSTRAINT "tax_categories_rate_range" CHECK ("tax_categories"."rate_ppm" between 0 and 1000000);