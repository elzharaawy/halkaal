CREATE TABLE "asset_changes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"field" text NOT NULL,
	"before" text NOT NULL,
	"after" text NOT NULL,
	"by_name" text NOT NULL,
	"by_membership_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_changes_field_check" CHECK ("asset_changes"."field" in ('name', 'kind', 'note'))
);
--> statement-breakpoint
CREATE TABLE "asset_depreciation" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"n" integer NOT NULL,
	"month" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	CONSTRAINT "asset_depreciation_month_unique" UNIQUE("asset_id","month"),
	CONSTRAINT "asset_depreciation_n_unique" UNIQUE("asset_id","n"),
	CONSTRAINT "asset_depreciation_amount_check" CHECK ("asset_depreciation"."amount_minor" >= 0 and "asset_depreciation"."n" >= 1)
);
--> statement-breakpoint
CREATE TABLE "asset_disposals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"entry_date" date NOT NULL,
	"cost_minor" bigint NOT NULL,
	"lost_minor" bigint NOT NULL,
	"paid_minor" bigint NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"by_name" text NOT NULL,
	"by_membership_id" uuid NOT NULL,
	"undone_at" timestamp with time zone,
	"undone_on" date,
	"undone_by_name" text,
	"undone_by_membership_id" uuid,
	"undone_reason" text,
	CONSTRAINT "asset_disposals_money_check" CHECK ("asset_disposals"."cost_minor" > 0 and "asset_disposals"."lost_minor" between 0 and "asset_disposals"."cost_minor" and "asset_disposals"."paid_minor" >= 0
        and ("asset_disposals"."kind" = 'sold' or "asset_disposals"."paid_minor" = 0)),
	CONSTRAINT "asset_disposals_undone_check" CHECK (num_nulls("asset_disposals"."undone_at", "asset_disposals"."undone_on", "asset_disposals"."undone_by_name", "asset_disposals"."undone_reason") in (0, 4)
        and ("asset_disposals"."undone_on" is null or "asset_disposals"."undone_on" >= "asset_disposals"."entry_date"))
);
--> statement-breakpoint
CREATE TABLE "depreciation_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"month" text NOT NULL,
	"entry_date" date NOT NULL,
	"total_minor" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "depreciation_runs_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "depreciation_runs_total_check" CHECK ("depreciation_runs"."total_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "fixed_assets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"how" text NOT NULL,
	"journal_line_id" uuid,
	"on_books_from" date NOT NULL,
	"cost_minor" bigint NOT NULL,
	"end_value_minor" bigint DEFAULT 0 NOT NULL,
	"lost_before_minor" bigint DEFAULT 0 NOT NULL,
	"months" integer NOT NULL,
	"first_month" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_name" text NOT NULL,
	"created_by_membership_id" uuid NOT NULL,
	"undone_at" timestamp with time zone,
	"undone_on" date,
	"undone_by_name" text,
	"undone_by_membership_id" uuid,
	"undone_reason" text,
	CONSTRAINT "fixed_assets_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "fixed_assets_line_check" CHECK (("fixed_assets"."how" in ('booked', 'expense')) = ("fixed_assets"."journal_line_id" is not null)),
	CONSTRAINT "fixed_assets_money_check" CHECK ("fixed_assets"."cost_minor" > 0 and "fixed_assets"."end_value_minor" >= 0 and "fixed_assets"."lost_before_minor" >= 0
        and ("fixed_assets"."how" = 'owned' or "fixed_assets"."lost_before_minor" = 0)
        and "fixed_assets"."lost_before_minor" <= "fixed_assets"."cost_minor"
        and ("fixed_assets"."months" = 0 or "fixed_assets"."cost_minor" > "fixed_assets"."end_value_minor" + "fixed_assets"."lost_before_minor")),
	CONSTRAINT "fixed_assets_months_check" CHECK ("fixed_assets"."months" between 0 and 600),
	CONSTRAINT "fixed_assets_first_month_check" CHECK ("fixed_assets"."first_month" ~ '^\d{4}-(0[1-9]|1[0-2])$' and "fixed_assets"."first_month" >= to_char("fixed_assets"."on_books_from", 'YYYY-MM')),
	CONSTRAINT "fixed_assets_undone_check" CHECK (num_nulls("fixed_assets"."undone_at", "fixed_assets"."undone_on", "fixed_assets"."undone_by_name", "fixed_assets"."undone_reason") in (0, 4)
        and ("fixed_assets"."undone_on" is null or "fixed_assets"."undone_on" >= "fixed_assets"."on_books_from"))
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "purpose" text;--> statement-breakpoint
ALTER TABLE "asset_changes" ADD CONSTRAINT "asset_changes_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_changes" ADD CONSTRAINT "asset_changes_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_changes" ADD CONSTRAINT "asset_changes_asset_fk" FOREIGN KEY ("asset_id","org_id") REFERENCES "public"."fixed_assets"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_changes" ADD CONSTRAINT "asset_changes_by_fk" FOREIGN KEY ("by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_depreciation" ADD CONSTRAINT "asset_depreciation_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_depreciation" ADD CONSTRAINT "asset_depreciation_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_depreciation" ADD CONSTRAINT "asset_depreciation_asset_fk" FOREIGN KEY ("asset_id","org_id") REFERENCES "public"."fixed_assets"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_depreciation" ADD CONSTRAINT "asset_depreciation_run_fk" FOREIGN KEY ("run_id","org_id") REFERENCES "public"."depreciation_runs"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_disposals" ADD CONSTRAINT "asset_disposals_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_disposals" ADD CONSTRAINT "asset_disposals_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_disposals" ADD CONSTRAINT "asset_disposals_asset_fk" FOREIGN KEY ("asset_id","org_id") REFERENCES "public"."fixed_assets"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_disposals" ADD CONSTRAINT "asset_disposals_by_fk" FOREIGN KEY ("by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_disposals" ADD CONSTRAINT "asset_disposals_undone_by_fk" FOREIGN KEY ("undone_by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depreciation_runs" ADD CONSTRAINT "depreciation_runs_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depreciation_runs" ADD CONSTRAINT "depreciation_runs_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depreciation_runs" ADD CONSTRAINT "depreciation_runs_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_by_fk" FOREIGN KEY ("created_by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_undone_by_fk" FOREIGN KEY ("undone_by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_line_fk" FOREIGN KEY ("journal_line_id","org_id") REFERENCES "public"."journal_lines"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "asset_changes_asset_idx" ON "asset_changes" USING btree ("asset_id","created_at");--> statement-breakpoint
CREATE INDEX "asset_depreciation_run_idx" ON "asset_depreciation" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "asset_depreciation_business_idx" ON "asset_depreciation" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "asset_disposals_live_unique" ON "asset_disposals" USING btree ("asset_id") WHERE "asset_disposals"."undone_at" is null;--> statement-breakpoint
CREATE INDEX "asset_disposals_business_idx" ON "asset_disposals" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "depreciation_runs_business_idx" ON "depreciation_runs" USING btree ("business_id","month");--> statement-breakpoint
CREATE INDEX "fixed_assets_business_idx" ON "fixed_assets" USING btree ("business_id","on_books_from");--> statement-breakpoint
CREATE INDEX "fixed_assets_line_idx" ON "fixed_assets" USING btree ("journal_line_id");--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_business_purpose_unique" UNIQUE("business_id","purpose");--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_purpose_check" CHECK ("accounts"."purpose" is null or "accounts"."purpose" in ('asset_cost', 'asset_lost', 'asset_expense', 'asset_result'));