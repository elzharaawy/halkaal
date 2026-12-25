CREATE TABLE "rota_shifts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"membership_id" uuid,
	"job_role_id" uuid,
	"trading_day" date NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"break_minutes" integer DEFAULT 0 NOT NULL,
	"note" text,
	"published_at" timestamp with time zone,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rota_shifts_times_check" CHECK ("rota_shifts"."ends_at" > "rota_shifts"."starts_at"),
	CONSTRAINT "rota_shifts_break_check" CHECK ("rota_shifts"."break_minutes" >= 0 and "rota_shifts"."break_minutes" * interval '1 minute' < "rota_shifts"."ends_at" - "rota_shifts"."starts_at"),
	CONSTRAINT "rota_shifts_who_check" CHECK ("rota_shifts"."membership_id" is not null or "rota_shifts"."job_role_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "rota_shifts" ADD CONSTRAINT "rota_shifts_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rota_shifts" ADD CONSTRAINT "rota_shifts_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rota_shifts" ADD CONSTRAINT "rota_shifts_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rota_shifts" ADD CONSTRAINT "rota_shifts_membership_fk" FOREIGN KEY ("membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rota_shifts" ADD CONSTRAINT "rota_shifts_job_role_fk" FOREIGN KEY ("job_role_id","org_id") REFERENCES "public"."job_roles"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rota_shifts_location_day_idx" ON "rota_shifts" USING btree ("location_id","trading_day");--> statement-breakpoint
CREATE INDEX "rota_shifts_person_day_idx" ON "rota_shifts" USING btree ("membership_id","trading_day");