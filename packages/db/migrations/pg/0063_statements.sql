ALTER TABLE "businesses" ADD COLUMN "fiscal_year_start_month" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "kind" text DEFAULT 'venue' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "locations_one_head_office" ON "locations" USING btree ("business_id") WHERE "locations"."kind" = 'head_office';--> statement-breakpoint
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_fiscal_year_start_month" CHECK ("businesses"."fiscal_year_start_month" BETWEEN 1 AND 12);--> statement-breakpoint
ALTER TABLE "locations" ADD CONSTRAINT "locations_kind" CHECK ("locations"."kind" IN ('venue', 'head_office'));