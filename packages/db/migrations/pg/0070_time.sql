CREATE TABLE "time_breaks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"paid" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "time_breaks_order_check" CHECK ("time_breaks"."ended_at" is null or "time_breaks"."ended_at" >= "time_breaks"."started_at")
);
--> statement-breakpoint
CREATE TABLE "time_entries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"job_role_id" uuid,
	"trading_day" date NOT NULL,
	"clocked_in_at" timestamp with time zone NOT NULL,
	"clocked_out_at" timestamp with time zone,
	"source" text DEFAULT 'terminal' NOT NULL,
	"device_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "time_entries_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "time_entries_order_check" CHECK ("time_entries"."clocked_out_at" is null or "time_entries"."clocked_out_at" >= "time_entries"."clocked_in_at"),
	CONSTRAINT "time_entries_source_check" CHECK ("time_entries"."source" in ('terminal', 'relay', 'hq'))
);
--> statement-breakpoint
ALTER TABLE "time_breaks" ADD CONSTRAINT "time_breaks_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_breaks" ADD CONSTRAINT "time_breaks_entry_fk" FOREIGN KEY ("entry_id","org_id") REFERENCES "public"."time_entries"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_membership_fk" FOREIGN KEY ("membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_job_role_fk" FOREIGN KEY ("job_role_id","org_id") REFERENCES "public"."job_roles"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "time_breaks_one_open" ON "time_breaks" USING btree ("entry_id") WHERE "time_breaks"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "time_breaks_entry_idx" ON "time_breaks" USING btree ("entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "time_entries_one_open" ON "time_entries" USING btree ("membership_id") WHERE "time_entries"."clocked_out_at" is null;--> statement-breakpoint
CREATE INDEX "time_entries_location_day_idx" ON "time_entries" USING btree ("location_id","trading_day");