CREATE TABLE "hq_shift_closes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"counted_minor" bigint NOT NULL,
	"seen_expected_minor" bigint NOT NULL,
	"seen_counted_minor" bigint,
	"reason" text NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"detail" text,
	"requested_by_membership_id" uuid NOT NULL,
	"requested_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"handed_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	CONSTRAINT "hq_shift_closes_status_check" CHECK ("hq_shift_closes"."status" in ('waiting', 'done', 'refused', 'expired')),
	CONSTRAINT "hq_shift_closes_counted_check" CHECK ("hq_shift_closes"."counted_minor" >= 0),
	CONSTRAINT "hq_shift_closes_reason_check" CHECK (length("hq_shift_closes"."reason") >= 3)
);
--> statement-breakpoint
CREATE TABLE "payment_checks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"note" text,
	"by_membership_id" uuid NOT NULL,
	"by_name" text NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_checks_outcome_check" CHECK ("payment_checks"."outcome" in ('confirmed', 'problem')),
	CONSTRAINT "payment_checks_problem_note" CHECK ("payment_checks"."outcome" = 'confirmed' or length(coalesce("payment_checks"."note", '')) > 0)
);
--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "check_payments" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "to_check" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "hq_shift_closes" ADD CONSTRAINT "hq_shift_closes_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hq_shift_closes" ADD CONSTRAINT "hq_shift_closes_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hq_shift_closes" ADD CONSTRAINT "hq_shift_closes_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hq_shift_closes" ADD CONSTRAINT "hq_shift_closes_shift_fk" FOREIGN KEY ("shift_id","org_id") REFERENCES "public"."shifts"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hq_shift_closes" ADD CONSTRAINT "hq_shift_closes_by_fk" FOREIGN KEY ("requested_by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_checks" ADD CONSTRAINT "payment_checks_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_checks" ADD CONSTRAINT "payment_checks_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_checks" ADD CONSTRAINT "payment_checks_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_checks" ADD CONSTRAINT "payment_checks_order_fk" FOREIGN KEY ("order_id","org_id") REFERENCES "public"."orders"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_checks" ADD CONSTRAINT "payment_checks_payment_fk" FOREIGN KEY ("payment_id","org_id") REFERENCES "public"."payments"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_checks" ADD CONSTRAINT "payment_checks_by_fk" FOREIGN KEY ("by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hq_shift_closes_shift_idx" ON "hq_shift_closes" USING btree ("shift_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "hq_shift_closes_waiting_unique" ON "hq_shift_closes" USING btree ("shift_id") WHERE "hq_shift_closes"."status" = 'waiting';--> statement-breakpoint
CREATE UNIQUE INDEX "hq_shift_closes_done_unique" ON "hq_shift_closes" USING btree ("shift_id") WHERE "hq_shift_closes"."status" = 'done';--> statement-breakpoint
CREATE INDEX "hq_shift_closes_location_waiting_idx" ON "hq_shift_closes" USING btree ("location_id") WHERE "hq_shift_closes"."status" = 'waiting';--> statement-breakpoint
CREATE UNIQUE INDEX "payment_checks_once" ON "payment_checks" USING btree ("payment_id","outcome");--> statement-breakpoint
CREATE INDEX "payments_to_check_idx" ON "payments" USING btree ("location_id","created_at") WHERE "payments"."to_check";