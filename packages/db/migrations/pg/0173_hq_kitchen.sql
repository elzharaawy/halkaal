CREATE TABLE "hq_kitchen_commands" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"action" text NOT NULL,
	"ticket_id" uuid,
	"steps" jsonb,
	"status" text DEFAULT 'waiting' NOT NULL,
	"detail" text,
	"requested_by_membership_id" uuid NOT NULL,
	"requested_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "hq_kitchen_commands_status_check" CHECK ("hq_kitchen_commands"."status" in ('waiting', 'done', 'refused', 'expired')),
	CONSTRAINT "hq_kitchen_commands_action_check" CHECK (case "hq_kitchen_commands"."action" when 'recall' then "hq_kitchen_commands"."ticket_id" is null when 'steps' then "hq_kitchen_commands"."ticket_id" is not null and "hq_kitchen_commands"."steps" is not null when 'bump' then "hq_kitchen_commands"."ticket_id" is not null when 'served' then "hq_kitchen_commands"."ticket_id" is not null else false end)
);
--> statement-breakpoint
ALTER TABLE "relay_streams" ADD COLUMN "kitchen_watched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "hq_kitchen_commands" ADD CONSTRAINT "hq_kitchen_commands_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hq_kitchen_commands" ADD CONSTRAINT "hq_kitchen_commands_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hq_kitchen_commands" ADD CONSTRAINT "hq_kitchen_commands_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hq_kitchen_commands" ADD CONSTRAINT "hq_kitchen_commands_by_fk" FOREIGN KEY ("requested_by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hq_kitchen_commands_location_idx" ON "hq_kitchen_commands" USING btree ("location_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "hq_kitchen_commands_ticket_waiting_unique" ON "hq_kitchen_commands" USING btree ("ticket_id") WHERE "hq_kitchen_commands"."status" = 'waiting';--> statement-breakpoint
CREATE UNIQUE INDEX "hq_kitchen_commands_recall_waiting_unique" ON "hq_kitchen_commands" USING btree ("location_id") WHERE "hq_kitchen_commands"."status" = 'waiting' and "hq_kitchen_commands"."action" = 'recall';