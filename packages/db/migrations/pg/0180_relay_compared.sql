ALTER TABLE "orders" ADD COLUMN "relay_device_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "relay_version" integer;--> statement-breakpoint
ALTER TABLE "sync_quarantine" ADD COLUMN "kept_reason" text;--> statement-breakpoint
ALTER TABLE "sync_quarantine" ADD CONSTRAINT "sync_quarantine_kept_check" CHECK ("sync_quarantine"."kept_reason" is null or ("sync_quarantine"."status" = 'replayed' and length("sync_quarantine"."kept_reason") between 1 and 300));