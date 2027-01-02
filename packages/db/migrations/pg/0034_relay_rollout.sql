CREATE TABLE "relay_rollouts" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"everyone_version" text,
	"paused" boolean DEFAULT false NOT NULL,
	"updated_by_name" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "relay_pilot" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "relay_streams" ADD COLUMN "software_version" text;--> statement-breakpoint
ALTER TABLE "relay_streams" ADD COLUMN "software" jsonb;--> statement-breakpoint
ALTER TABLE "relay_rollouts" ADD CONSTRAINT "relay_rollouts_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;