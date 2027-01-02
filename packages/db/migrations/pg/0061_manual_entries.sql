CREATE TABLE "manual_entry_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid,
	"kind" text DEFAULT 'entry' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"entry_date" date NOT NULL,
	"description" text NOT NULL,
	"note" text,
	"auto_reverse_on" date,
	"lines" jsonb NOT NULL,
	"debit_minor" bigint NOT NULL,
	"credit_minor" bigint NOT NULL,
	"reverses_entry_id" uuid,
	"requested_by_user_id" uuid NOT NULL,
	"requested_by_name" text NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp with time zone,
	"decided_by_user_id" uuid,
	"decided_by_name" text,
	"decided_at" timestamp with time zone,
	"reject_reason" text,
	"entry_id" uuid,
	"auto_reversal_entry_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "manual_entry_requests_status" CHECK ("manual_entry_requests"."status" IN ('draft', 'pending', 'posted', 'rejected', 'withdrawn')),
	CONSTRAINT "manual_entry_requests_kind" CHECK ("manual_entry_requests"."kind" IN ('entry', 'reversal')),
	CONSTRAINT "manual_entry_requests_reversal" CHECK (("manual_entry_requests"."kind" = 'reversal') = ("manual_entry_requests"."reverses_entry_id" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "manual_entry_requests" ADD CONSTRAINT "manual_entry_requests_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_entry_requests" ADD CONSTRAINT "manual_entry_requests_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_entry_requests" ADD CONSTRAINT "manual_entry_requests_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_entry_requests" ADD CONSTRAINT "manual_entry_requests_entry_fk" FOREIGN KEY ("entry_id","org_id") REFERENCES "public"."journal_entries"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_entry_requests" ADD CONSTRAINT "manual_entry_requests_auto_reversal_fk" FOREIGN KEY ("auto_reversal_entry_id","org_id") REFERENCES "public"."journal_entries"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_entry_requests" ADD CONSTRAINT "manual_entry_requests_reverses_fk" FOREIGN KEY ("reverses_entry_id","org_id") REFERENCES "public"."journal_entries"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "manual_entry_requests_one_reversal" ON "manual_entry_requests" USING btree ("reverses_entry_id") WHERE "manual_entry_requests"."kind" = 'reversal' AND "manual_entry_requests"."status" IN ('draft', 'pending', 'posted');--> statement-breakpoint
CREATE INDEX "manual_entry_requests_business_idx" ON "manual_entry_requests" USING btree ("business_id","status");