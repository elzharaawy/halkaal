CREATE TABLE "kitchen_reprints" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"order_number" integer NOT NULL,
	"table_name" text,
	"station_name" text,
	"items" jsonb NOT NULL,
	"had_not_printed" boolean NOT NULL,
	"source" text NOT NULL,
	"reason" text NOT NULL,
	"by_membership_id" uuid,
	"by_name" text NOT NULL,
	"tablet_name" text,
	"printed_at" timestamp with time zone NOT NULL,
	"trading_day" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kitchen_reprints_source_check" CHECK ("kitchen_reprints"."source" in ('till', 'console'))
);
--> statement-breakpoint
CREATE TABLE "write_off_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"reason" text NOT NULL,
	"owed_minor" bigint NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"asked_by_user_id" uuid NOT NULL,
	"asked_by_membership_id" uuid NOT NULL,
	"asked_by_name" text NOT NULL,
	"asked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by_user_id" uuid,
	"decided_by_membership_id" uuid,
	"decided_by_name" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"own_approval" boolean DEFAULT false NOT NULL,
	CONSTRAINT "write_off_requests_amount_check" CHECK ("write_off_requests"."amount_minor" > 0),
	CONSTRAINT "write_off_requests_status_check" CHECK ("write_off_requests"."status" in ('waiting', 'approved', 'rejected', 'withdrawn')),
	CONSTRAINT "write_off_requests_decided_check" CHECK (("write_off_requests"."status" = 'waiting') = ("write_off_requests"."decided_at" is null)
        and ("write_off_requests"."decided_at" is null) = ("write_off_requests"."decided_by_name" is null)
        and ("write_off_requests"."decided_at" is null) = ("write_off_requests"."decided_by_user_id" is null)
        and ("write_off_requests"."status" <> 'rejected' or "write_off_requests"."decision_note" is not null)),
	CONSTRAINT "write_off_requests_own_check" CHECK ("write_off_requests"."own_approval" = ("write_off_requests"."status" = 'approved' and "write_off_requests"."decided_by_user_id" is not distinct from "write_off_requests"."asked_by_user_id"))
);
--> statement-breakpoint
ALTER TABLE "guest_credit_entries" ADD COLUMN "undone_by_membership_id" uuid;--> statement-breakpoint
ALTER TABLE "kitchen_reprints" ADD CONSTRAINT "kitchen_reprints_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kitchen_reprints" ADD CONSTRAINT "kitchen_reprints_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kitchen_reprints" ADD CONSTRAINT "kitchen_reprints_by_fk" FOREIGN KEY ("by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "write_off_requests" ADD CONSTRAINT "write_off_requests_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "write_off_requests" ADD CONSTRAINT "write_off_requests_asked_by_user_id_users_id_fk" FOREIGN KEY ("asked_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "write_off_requests" ADD CONSTRAINT "write_off_requests_decided_by_user_id_users_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "write_off_requests" ADD CONSTRAINT "write_off_requests_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "write_off_requests" ADD CONSTRAINT "write_off_requests_customer_fk" FOREIGN KEY ("customer_id","org_id") REFERENCES "public"."customers"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "write_off_requests" ADD CONSTRAINT "write_off_requests_asked_by_fk" FOREIGN KEY ("asked_by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "write_off_requests" ADD CONSTRAINT "write_off_requests_decided_by_fk" FOREIGN KEY ("decided_by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kitchen_reprints_day_idx" ON "kitchen_reprints" USING btree ("location_id","trading_day");--> statement-breakpoint
CREATE UNIQUE INDEX "write_off_requests_waiting_unique" ON "write_off_requests" USING btree ("customer_id") WHERE "write_off_requests"."status" = 'waiting';--> statement-breakpoint
CREATE INDEX "write_off_requests_business_idx" ON "write_off_requests" USING btree ("business_id","status","decided_at");--> statement-breakpoint
ALTER TABLE "guest_credit_entries" ADD CONSTRAINT "guest_credit_entries_undone_by_fk" FOREIGN KEY ("undone_by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;