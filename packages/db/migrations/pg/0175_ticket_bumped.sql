-- The kitchen's bump, beside "done". Tickets finished before count as bumped, so none of them comes back on a screen.
ALTER TABLE "kitchen_tickets" ADD COLUMN "bumped_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "kitchen_tickets_done_idx" ON "kitchen_tickets" USING btree ("location_id","done_at");--> statement-breakpoint
UPDATE "kitchen_tickets" SET "bumped_at" = coalesce("done_at", "sent_at") WHERE "status" = 'done';
