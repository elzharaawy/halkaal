ALTER TABLE "accounts" ADD COLUMN "report_group" text;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "is_system" boolean DEFAULT false NOT NULL;