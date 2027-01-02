CREATE TABLE "job_roles" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"name" text NOT NULL,
	"default_rate_minor" bigint NOT NULL,
	"tipped" boolean DEFAULT false NOT NULL,
	"tone" text DEFAULT 'info' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_roles_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "job_roles_rate_check" CHECK ("job_roles"."default_rate_minor" >= 0),
	CONSTRAINT "job_roles_tone_check" CHECK ("job_roles"."tone" in ('info', 'success', 'warning', 'danger', 'primary'))
);
--> statement-breakpoint
CREATE TABLE "labour_settings" (
	"location_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"state" text,
	"workweek_start" integer DEFAULT 1 NOT NULL,
	"overtime_rule" text DEFAULT 'weekly40' NOT NULL,
	"rounding_minutes" integer DEFAULT 0 NOT NULL,
	"auto_break_minutes" integer,
	"auto_break_after_minutes" integer,
	"updated_by_name" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "labour_settings_state_check" CHECK ("labour_settings"."state" is null or "labour_settings"."state" ~ '^[A-Z]{2}$'),
	CONSTRAINT "labour_settings_week_check" CHECK ("labour_settings"."workweek_start" between 0 and 6),
	CONSTRAINT "labour_settings_rule_check" CHECK ("labour_settings"."overtime_rule" in ('weekly40')),
	CONSTRAINT "labour_settings_rounding_check" CHECK ("labour_settings"."rounding_minutes" in (0, 5, 6, 15)),
	CONSTRAINT "labour_settings_break_check" CHECK (("labour_settings"."auto_break_minutes" is null) = ("labour_settings"."auto_break_after_minutes" is null))
);
--> statement-breakpoint
CREATE TABLE "minimum_wages" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"valid_from" date NOT NULL,
	"minimum_minor" bigint NOT NULL,
	"tipped_minimum_minor" bigint NOT NULL,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "minimum_wages_amounts_check" CHECK ("minimum_wages"."minimum_minor" >= 0 and "minimum_wages"."tipped_minimum_minor" >= 0 and "minimum_wages"."tipped_minimum_minor" <= "minimum_wages"."minimum_minor")
);
--> statement-breakpoint
CREATE TABLE "staff_profiles" (
	"membership_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"employment_type" text DEFAULT 'hourly' NOT NULL,
	"exempt" boolean DEFAULT false NOT NULL,
	"salary_minor" bigint,
	"home_location_id" uuid,
	"default_job_role_id" uuid,
	"started_on" date,
	"ended_on" date,
	"payroll_id" text,
	"updated_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_profiles_type_check" CHECK ("staff_profiles"."employment_type" in ('hourly', 'salaried')),
	CONSTRAINT "staff_profiles_salary_check" CHECK (("staff_profiles"."employment_type" = 'salaried' and ("staff_profiles"."salary_minor" is null or "staff_profiles"."salary_minor" >= 0)) or ("staff_profiles"."employment_type" = 'hourly' and "staff_profiles"."salary_minor" is null)),
	CONSTRAINT "staff_profiles_dates_check" CHECK ("staff_profiles"."ended_on" is null or "staff_profiles"."started_on" is null or "staff_profiles"."ended_on" >= "staff_profiles"."started_on")
);
--> statement-breakpoint
CREATE TABLE "staff_rates" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"job_role_id" uuid NOT NULL,
	"rate_minor" bigint NOT NULL,
	"valid_from" date NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_rates_rate_check" CHECK ("staff_rates"."rate_minor" >= 0)
);
--> statement-breakpoint
ALTER TABLE "job_roles" ADD CONSTRAINT "job_roles_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_roles" ADD CONSTRAINT "job_roles_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labour_settings" ADD CONSTRAINT "labour_settings_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labour_settings" ADD CONSTRAINT "labour_settings_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labour_settings" ADD CONSTRAINT "labour_settings_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "minimum_wages" ADD CONSTRAINT "minimum_wages_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "minimum_wages" ADD CONSTRAINT "minimum_wages_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_profiles" ADD CONSTRAINT "staff_profiles_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_profiles" ADD CONSTRAINT "staff_profiles_membership_fk" FOREIGN KEY ("membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_profiles" ADD CONSTRAINT "staff_profiles_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_profiles" ADD CONSTRAINT "staff_profiles_home_location_fk" FOREIGN KEY ("home_location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_profiles" ADD CONSTRAINT "staff_profiles_default_job_role_fk" FOREIGN KEY ("default_job_role_id","org_id") REFERENCES "public"."job_roles"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_rates" ADD CONSTRAINT "staff_rates_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_rates" ADD CONSTRAINT "staff_rates_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_rates" ADD CONSTRAINT "staff_rates_membership_fk" FOREIGN KEY ("membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_rates" ADD CONSTRAINT "staff_rates_job_role_fk" FOREIGN KEY ("job_role_id","org_id") REFERENCES "public"."job_roles"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "job_roles_business_name_unique" ON "job_roles" USING btree ("business_id",lower("name"));--> statement-breakpoint
CREATE INDEX "minimum_wages_location_idx" ON "minimum_wages" USING btree ("location_id","valid_from");--> statement-breakpoint
CREATE INDEX "staff_rates_membership_idx" ON "staff_rates" USING btree ("membership_id","valid_from");