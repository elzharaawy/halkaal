CREATE TABLE "leave_adjustments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"policy_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"day" date NOT NULL,
	"seconds" integer NOT NULL,
	"reason" text NOT NULL,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_adjustments_kind_check" CHECK ("leave_adjustments"."kind" in ('adjust', 'reported')),
	CONSTRAINT "leave_adjustments_reported_check" CHECK ("leave_adjustments"."kind" = 'adjust' or "leave_adjustments"."seconds" >= 0),
	CONSTRAINT "leave_adjustments_reason_check" CHECK (length(trim("leave_adjustments"."reason")) > 0)
);
--> statement-breakpoint
CREATE TABLE "leave_policies" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"tracked_by" text NOT NULL,
	"accrual_ppm" integer DEFAULT 0 NOT NULL,
	"yearly_grant_seconds" integer DEFAULT 0 NOT NULL,
	"cap_seconds" integer,
	"carry_over_seconds" integer,
	"is_active" boolean DEFAULT true NOT NULL,
	"updated_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_policies_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "leave_policies_kind_check" CHECK ("leave_policies"."kind" in ('pto', 'sick', 'unpaid')),
	CONSTRAINT "leave_policies_tracked_check" CHECK ("leave_policies"."tracked_by" in ('tably', 'provider', 'none') and (("leave_policies"."kind" = 'unpaid') = ("leave_policies"."tracked_by" = 'none'))),
	CONSTRAINT "leave_policies_numbers_check" CHECK ("leave_policies"."accrual_ppm" between 0 and 1000000 and "leave_policies"."yearly_grant_seconds" >= 0 and coalesce("leave_policies"."cap_seconds", 0) >= 0 and coalesce("leave_policies"."carry_over_seconds", 0) >= 0)
);
--> statement-breakpoint
CREATE TABLE "leave_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"policy_id" uuid NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"seconds" integer NOT NULL,
	"note" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_by_membership_id" uuid NOT NULL,
	"requested_by_name" text NOT NULL,
	"decided_by_membership_id" uuid,
	"decided_by_name" text,
	"decided_at" timestamp with time zone,
	"reject_reason" text,
	"self_approved" boolean DEFAULT false NOT NULL,
	"opened_shifts" integer DEFAULT 0 NOT NULL,
	"cancelled_by_name" text,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_requests_days_check" CHECK ("leave_requests"."ends_on" >= "leave_requests"."starts_on"),
	CONSTRAINT "leave_requests_seconds_check" CHECK ("leave_requests"."seconds" > 0),
	CONSTRAINT "leave_requests_status_check" CHECK ("leave_requests"."status" in ('pending', 'approved', 'rejected', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "leave_adjustments" ADD CONSTRAINT "leave_adjustments_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_adjustments" ADD CONSTRAINT "leave_adjustments_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_adjustments" ADD CONSTRAINT "leave_adjustments_policy_fk" FOREIGN KEY ("policy_id","org_id") REFERENCES "public"."leave_policies"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_adjustments" ADD CONSTRAINT "leave_adjustments_membership_fk" FOREIGN KEY ("membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_policies" ADD CONSTRAINT "leave_policies_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_policies" ADD CONSTRAINT "leave_policies_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_membership_fk" FOREIGN KEY ("membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_policy_fk" FOREIGN KEY ("policy_id","org_id") REFERENCES "public"."leave_policies"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "leave_adjustments_person_idx" ON "leave_adjustments" USING btree ("membership_id","policy_id");--> statement-breakpoint
CREATE UNIQUE INDEX "leave_policies_business_name_unique" ON "leave_policies" USING btree ("business_id",lower("name"));--> statement-breakpoint
CREATE INDEX "leave_requests_person_idx" ON "leave_requests" USING btree ("membership_id","starts_on");--> statement-breakpoint
CREATE INDEX "leave_requests_location_idx" ON "leave_requests" USING btree ("location_id","status");