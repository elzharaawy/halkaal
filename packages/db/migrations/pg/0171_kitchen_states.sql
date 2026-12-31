ALTER TABLE "order_lines" ADD COLUMN "void_asked_by_name" text;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "kitchen" jsonb;--> statement-breakpoint
CREATE INDEX "kitchen_tickets_order_idx" ON "kitchen_tickets" USING btree ("order_id");