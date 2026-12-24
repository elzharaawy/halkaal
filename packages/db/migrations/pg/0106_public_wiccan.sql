ALTER TABLE "dining_tables" DROP CONSTRAINT "dining_tables_location_name_unique";--> statement-breakpoint
ALTER TABLE "item_location_overrides" ADD COLUMN "availability_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "session_epoch" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "dining_tables_active_name_unique" ON "dining_tables" USING btree ("location_id","name") WHERE "dining_tables"."is_active";