CREATE TABLE "approval_alerts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"order_id" uuid,
	"order_number" integer,
	"table_name" text,
	"amount_minor" bigint,
	"what" text NOT NULL,
	"reason" text NOT NULL,
	"staff_name" text NOT NULL,
	"manager_name" text NOT NULL,
	"refusal" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"refused_at" timestamp with time zone NOT NULL,
	"seen_at" timestamp with time zone,
	"seen_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "approval_alerts" ADD CONSTRAINT "approval_alerts_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_alerts" ADD CONSTRAINT "approval_alerts_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approval_alerts_open_idx" ON "approval_alerts" USING btree ("org_id","location_id") WHERE "approval_alerts"."seen_at" is null;