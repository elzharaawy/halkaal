ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_event_unique";--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "pin_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_event_person_unique" UNIQUE("device_id","seq","kind","membership_id");