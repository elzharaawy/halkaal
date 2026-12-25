ALTER TABLE "online_orders" ADD COLUMN "anonymised_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "online_orders_retention_idx" ON "online_orders" USING btree ("created_at") WHERE "online_orders"."anonymised_at" is null;--> statement-breakpoint
ALTER TABLE "online_orders" ADD CONSTRAINT "online_orders_anonymised_check" CHECK ("online_orders"."anonymised_at" is null or ("online_orders"."guest_name" = 'Guest' and "online_orders"."guest_phone" = '' and "online_orders"."note" is null
        and "online_orders"."status" <> 'pending'));