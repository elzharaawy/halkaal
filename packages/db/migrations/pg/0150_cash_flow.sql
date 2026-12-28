CREATE TABLE "account_changes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"field" text NOT NULL,
	"before" text,
	"after" text,
	"by_membership_id" uuid NOT NULL,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_changes_field_check" CHECK ("account_changes"."field" in ('name', 'report_group', 'cash_flow', 'is_active'))
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "cash_flow" text;--> statement-breakpoint
ALTER TABLE "manual_entry_requests" ADD COLUMN "form" text;--> statement-breakpoint
ALTER TABLE "account_changes" ADD CONSTRAINT "account_changes_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_changes" ADD CONSTRAINT "account_changes_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_changes" ADD CONSTRAINT "account_changes_account_fk" FOREIGN KEY ("account_id","org_id") REFERENCES "public"."accounts"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_changes" ADD CONSTRAINT "account_changes_by_fk" FOREIGN KEY ("by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_changes_account_idx" ON "account_changes" USING btree ("account_id","created_at");--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_cash_flow_check" CHECK ("accounts"."cash_flow" is null or "accounts"."cash_flow" in ('operating', 'investing', 'financing') or ("accounts"."cash_flow" = 'cash' and "accounts"."type" = 'asset'));--> statement-breakpoint
ALTER TABLE "manual_entry_requests" ADD CONSTRAINT "manual_entry_requests_form" CHECK ("manual_entry_requests"."form" IS NULL OR ("manual_entry_requests"."form" = 'transfer' AND "manual_entry_requests"."kind" = 'entry'));