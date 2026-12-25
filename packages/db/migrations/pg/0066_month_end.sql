CREATE TABLE "accounting_periods" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"month" text NOT NULL,
	"locked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_by_name" text NOT NULL,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"unlocked_at" timestamp with time zone,
	"unlocked_by_name" text,
	"unlock_reason" text,
	CONSTRAINT "accounting_periods_month_check" CHECK ("accounting_periods"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
--> statement-breakpoint
CREATE TABLE "report_schedules" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid,
	"report_key" text NOT NULL,
	"cadence" text NOT NULL,
	"weekday" integer,
	"minute_of_day" integer NOT NULL,
	"covers" text NOT NULL,
	"membership_ids" uuid[] NOT NULL,
	"created_by_membership_id" uuid NOT NULL,
	"created_by_name" text NOT NULL,
	"next_run_at" timestamp with time zone NOT NULL,
	"last_sent_at" timestamp with time zone,
	"last_problem" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_schedules_cadence_check" CHECK (("report_schedules"."cadence" = 'weekly' and "report_schedules"."weekday" between 0 and 6) or ("report_schedules"."cadence" in ('daily', 'monthly') and "report_schedules"."weekday" is null)),
	CONSTRAINT "report_schedules_minute_check" CHECK ("report_schedules"."minute_of_day" between 0 and 1439)
);
--> statement-breakpoint
ALTER TABLE "journal_entries" ADD COLUMN "late_of" date;--> statement-breakpoint
ALTER TABLE "accounting_periods" ADD CONSTRAINT "accounting_periods_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounting_periods" ADD CONSTRAINT "accounting_periods_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_created_by_fk" FOREIGN KEY ("created_by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "accounting_periods_locked_unique" ON "accounting_periods" USING btree ("business_id","month") WHERE "accounting_periods"."unlocked_at" is null;--> statement-breakpoint
CREATE INDEX "report_schedules_due_idx" ON "report_schedules" USING btree ("next_run_at");--> statement-breakpoint
CREATE INDEX "report_schedules_business_idx" ON "report_schedules" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "journal_entries_late_idx" ON "journal_entries" USING btree ("business_id","late_of") WHERE "journal_entries"."late_of" is not null;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_late_before" CHECK ("journal_entries"."late_of" < "journal_entries"."entry_date");