ALTER TABLE "stock_counts" DROP CONSTRAINT "stock_counts_status_check";--> statement-breakpoint
DROP INDEX "stock_counts_regular_open_unique";--> statement-breakpoint
ALTER TABLE "stock_counts" ADD COLUMN "closing_day" date;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD COLUMN "sales_may_be_missing" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD COLUMN "cancelled_by_name" text;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_counts_closing_unique" ON "stock_counts" USING btree ("place_id","closing_day") WHERE "stock_counts"."closing_day" is not null and "stock_counts"."status" <> 'cancelled';--> statement-breakpoint
CREATE UNIQUE INDEX "stock_counts_regular_open_unique" ON "stock_counts" USING btree ("location_id","place_id") WHERE "stock_counts"."kind" = 'regular' and "stock_counts"."status" in ('open', 'counted');--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_closing_check" CHECK ("stock_counts"."closing_day" is null or ("stock_counts"."kind" = 'regular' and "stock_counts"."place_id" is not null and "stock_counts"."scope_area" is null and "stock_counts"."scope_category" is null));--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_cancelled_check" CHECK (("stock_counts"."status" = 'cancelled') = ("stock_counts"."cancelled_at" is not null) and ("stock_counts"."status" <> 'cancelled' or ("stock_counts"."kind" = 'regular' and "stock_counts"."cancelled_by_name" is not null)));--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_status_check" CHECK ("stock_counts"."status" in ('open', 'counted', 'posted', 'cancelled'));