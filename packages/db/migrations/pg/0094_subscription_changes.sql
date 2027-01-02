CREATE TABLE "subscription_changes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"action" text NOT NULL,
	"before" jsonb NOT NULL,
	"after" jsonb NOT NULL,
	"changed_by" text NOT NULL,
	"os_user" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscription_changes_action_check" CHECK ("subscription_changes"."action" in ('activate', 'extend', 'cancel')),
	CONSTRAINT "subscription_changes_text_check" CHECK (length(trim("subscription_changes"."changed_by")) > 0 and length(trim("subscription_changes"."reason")) > 0)
);
--> statement-breakpoint
ALTER TABLE "subscription_changes" ADD CONSTRAINT "subscription_changes_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "subscription_changes_org_idx" ON "subscription_changes" USING btree ("org_id","created_at");