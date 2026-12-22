ALTER TABLE "time_entry_changes" ADD COLUMN "decided_by_membership_id" uuid;--> statement-breakpoint
ALTER TABLE "time_entry_changes" ADD COLUMN "self_approved" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "timesheet_approvals" ADD COLUMN "self_approved" boolean DEFAULT false NOT NULL;