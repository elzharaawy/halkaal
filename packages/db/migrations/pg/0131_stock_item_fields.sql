ALTER TABLE "stock_items" ADD COLUMN "max_milli" bigint;--> statement-breakpoint
ALTER TABLE "stock_items" ADD COLUMN "own_category" text;--> statement-breakpoint
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_max_check" CHECK ("stock_items"."max_milli" is null or ("stock_items"."max_milli" > 0 and "stock_items"."max_milli" >= coalesce("stock_items"."par_milli", 0)));