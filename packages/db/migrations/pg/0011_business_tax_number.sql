ALTER TABLE "businesses" ADD COLUMN "tax_number" text;--> statement-breakpoint
UPDATE "businesses" SET "tax_number" = "vat_number";
