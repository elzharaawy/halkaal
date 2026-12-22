CREATE TABLE "pay_run_imports" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"pay_run_id" uuid NOT NULL,
	"file_name" text,
	"taxes_remitted_by_provider" boolean NOT NULL,
	"imported_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_run_imports_id_org_unique" UNIQUE("id","org_id")
);
--> statement-breakpoint
CREATE TABLE "pay_run_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"pay_run_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"name" text NOT NULL,
	"location_id" uuid NOT NULL,
	"location_name" text NOT NULL,
	"regular_seconds" integer NOT NULL,
	"overtime_seconds" integer NOT NULL,
	"pto_seconds" integer NOT NULL,
	"sick_seconds" integer NOT NULL,
	"unpaid_seconds" integer NOT NULL,
	"gross_estimate_minor" bigint,
	"card_tips_minor" bigint NOT NULL,
	"cash_tips_minor" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_run_lines_unique" UNIQUE("pay_run_id","membership_id","location_id")
);
--> statement-breakpoint
CREATE TABLE "pay_run_results" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"import_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"gross_minor" bigint NOT NULL,
	"tips_minor" bigint NOT NULL,
	"employee_taxes_minor" bigint NOT NULL,
	"deductions_minor" bigint NOT NULL,
	"net_minor" bigint NOT NULL,
	"employer_taxes_minor" bigint NOT NULL,
	"employer_benefits_minor" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_run_results_unique" UNIQUE("import_id","membership_id"),
	CONSTRAINT "pay_run_results_adds_up_check" CHECK ("pay_run_results"."net_minor" = "pay_run_results"."gross_minor" + "pay_run_results"."tips_minor" - "pay_run_results"."employee_taxes_minor" - "pay_run_results"."deductions_minor")
);
--> statement-breakpoint
CREATE TABLE "pay_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"pay_period_id" uuid NOT NULL,
	"status" text DEFAULT 'exported' NOT NULL,
	"exported_by_name" text NOT NULL,
	"exported_at" timestamp with time zone DEFAULT now() NOT NULL,
	"posted_by_name" text,
	"posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_runs_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "pay_runs_period_unique" UNIQUE("pay_period_id"),
	CONSTRAINT "pay_runs_status_check" CHECK ("pay_runs"."status" in ('exported', 'imported', 'posted'))
);
--> statement-breakpoint
ALTER TABLE "tip_payouts" DROP CONSTRAINT "tip_payouts_method_check";--> statement-breakpoint
ALTER TABLE "tip_payouts" ADD COLUMN "pay_run_id" uuid;--> statement-breakpoint
ALTER TABLE "pay_run_imports" ADD CONSTRAINT "pay_run_imports_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_run_imports" ADD CONSTRAINT "pay_run_imports_run_fk" FOREIGN KEY ("pay_run_id","org_id") REFERENCES "public"."pay_runs"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_run_lines" ADD CONSTRAINT "pay_run_lines_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_run_lines" ADD CONSTRAINT "pay_run_lines_run_fk" FOREIGN KEY ("pay_run_id","org_id") REFERENCES "public"."pay_runs"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_run_lines" ADD CONSTRAINT "pay_run_lines_membership_fk" FOREIGN KEY ("membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_run_lines" ADD CONSTRAINT "pay_run_lines_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_run_results" ADD CONSTRAINT "pay_run_results_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_run_results" ADD CONSTRAINT "pay_run_results_import_fk" FOREIGN KEY ("import_id","org_id") REFERENCES "public"."pay_run_imports"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_run_results" ADD CONSTRAINT "pay_run_results_membership_fk" FOREIGN KEY ("membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_runs" ADD CONSTRAINT "pay_runs_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_runs" ADD CONSTRAINT "pay_runs_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_runs" ADD CONSTRAINT "pay_runs_period_fk" FOREIGN KEY ("pay_period_id","org_id") REFERENCES "public"."pay_periods"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pay_run_imports_run_idx" ON "pay_run_imports" USING btree ("pay_run_id","created_at");--> statement-breakpoint
ALTER TABLE "tip_payouts" ADD CONSTRAINT "tip_payouts_method_check" CHECK (("tip_payouts"."method" = 'cash' AND "tip_payouts"."cash_movement_id" IS NOT NULL AND "tip_payouts"."pay_run_id" IS NULL) OR ("tip_payouts"."method" = 'bank' AND "tip_payouts"."cash_movement_id" IS NULL AND "tip_payouts"."pay_run_id" IS NULL) OR ("tip_payouts"."method" = 'payroll' AND "tip_payouts"."cash_movement_id" IS NULL AND "tip_payouts"."pay_run_id" IS NOT NULL));