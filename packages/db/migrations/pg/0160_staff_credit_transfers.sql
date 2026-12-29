CREATE TABLE "credit_transfers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"from_customer_id" uuid NOT NULL,
	"to_customer_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"reason" text NOT NULL,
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
	"entry_date" date,
	"due_on" date,
	"undone_at" timestamp with time zone,
	"undone_by_membership_id" uuid,
	"undone_by_name" text,
	"undone_reason" text,
	CONSTRAINT "credit_transfers_amount_check" CHECK ("credit_transfers"."amount_minor" > 0),
	CONSTRAINT "credit_transfers_parties_check" CHECK ("credit_transfers"."from_customer_id" <> "credit_transfers"."to_customer_id"),
	CONSTRAINT "credit_transfers_status_check" CHECK ("credit_transfers"."status" in ('waiting', 'approved', 'rejected', 'withdrawn')),
	CONSTRAINT "credit_transfers_decided_check" CHECK (("credit_transfers"."status" = 'waiting') = ("credit_transfers"."decided_at" is null)
        and ("credit_transfers"."decided_at" is null) = ("credit_transfers"."decided_by_name" is null)
        and ("credit_transfers"."decided_at" is null) = ("credit_transfers"."decided_by_user_id" is null)
        and ("credit_transfers"."status" <> 'rejected' or "credit_transfers"."decision_note" is not null)
        and ("credit_transfers"."status" = 'approved') = ("credit_transfers"."entry_date" is not null)
        and ("credit_transfers"."status" = 'approved') = ("credit_transfers"."due_on" is not null)),
	CONSTRAINT "credit_transfers_own_check" CHECK ("credit_transfers"."status" <> 'approved' or "credit_transfers"."decided_by_user_id" <> "credit_transfers"."asked_by_user_id"),
	CONSTRAINT "credit_transfers_undone_check" CHECK (("credit_transfers"."undone_at" is null) = ("credit_transfers"."undone_by_name" is null) and ("credit_transfers"."undone_at" is null) = ("credit_transfers"."undone_reason" is null)
        and ("credit_transfers"."undone_at" is null or "credit_transfers"."status" = 'approved'))
);
--> statement-breakpoint
CREATE TABLE "staff_credit_changes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"customer_id" uuid,
	"kind" text NOT NULL,
	"before" jsonb,
	"after" jsonb NOT NULL,
	"by_membership_id" uuid NOT NULL,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_credit_changes_kind_check" CHECK ("staff_credit_changes"."kind" in ('settings', 'opened', 'limit', 'hold', 'release') and ("staff_credit_changes"."kind" = 'settings') = ("staff_credit_changes"."customer_id" is null))
);
--> statement-breakpoint
ALTER TABLE "guest_credit_entries" DROP CONSTRAINT "guest_credit_entries_kind_check";--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "staff_credit_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "staff_credit_limit_minor" bigint DEFAULT 10000 NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "staff_credit_due_days" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "membership_id" uuid;--> statement-breakpoint
ALTER TABLE "guest_credit_entries" ADD COLUMN "pay_run_id" uuid;--> statement-breakpoint
ALTER TABLE "credit_transfers" ADD CONSTRAINT "credit_transfers_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_transfers" ADD CONSTRAINT "credit_transfers_asked_by_user_id_users_id_fk" FOREIGN KEY ("asked_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_transfers" ADD CONSTRAINT "credit_transfers_decided_by_user_id_users_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_transfers" ADD CONSTRAINT "credit_transfers_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_transfers" ADD CONSTRAINT "credit_transfers_from_fk" FOREIGN KEY ("from_customer_id","org_id") REFERENCES "public"."customers"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_transfers" ADD CONSTRAINT "credit_transfers_to_fk" FOREIGN KEY ("to_customer_id","org_id") REFERENCES "public"."customers"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_transfers" ADD CONSTRAINT "credit_transfers_asked_by_fk" FOREIGN KEY ("asked_by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_transfers" ADD CONSTRAINT "credit_transfers_decided_by_fk" FOREIGN KEY ("decided_by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_transfers" ADD CONSTRAINT "credit_transfers_undone_by_fk" FOREIGN KEY ("undone_by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_credit_changes" ADD CONSTRAINT "staff_credit_changes_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_credit_changes" ADD CONSTRAINT "staff_credit_changes_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_credit_changes" ADD CONSTRAINT "staff_credit_changes_customer_fk" FOREIGN KEY ("customer_id","org_id") REFERENCES "public"."customers"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_credit_changes" ADD CONSTRAINT "staff_credit_changes_by_fk" FOREIGN KEY ("by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "credit_transfers_business_idx" ON "credit_transfers" USING btree ("business_id","status","entry_date");--> statement-breakpoint
CREATE INDEX "credit_transfers_from_idx" ON "credit_transfers" USING btree ("from_customer_id");--> statement-breakpoint
CREATE INDEX "credit_transfers_to_idx" ON "credit_transfers" USING btree ("to_customer_id");--> statement-breakpoint
CREATE INDEX "staff_credit_changes_business_idx" ON "staff_credit_changes" USING btree ("business_id","created_at");--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_membership_fk" FOREIGN KEY ("membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_credit_entries" ADD CONSTRAINT "guest_credit_entries_pay_run_fk" FOREIGN KEY ("pay_run_id","org_id") REFERENCES "public"."pay_runs"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customers_membership_unique" ON "customers" USING btree ("business_id","membership_id") WHERE "customers"."membership_id" is not null;--> statement-breakpoint
CREATE INDEX "guest_credit_entries_pay_run_idx" ON "guest_credit_entries" USING btree ("pay_run_id") WHERE "guest_credit_entries"."pay_run_id" is not null;--> statement-breakpoint
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_staff_credit" CHECK ("businesses"."staff_credit_limit_minor" >= 0 AND "businesses"."staff_credit_due_days" BETWEEN 0 AND 365);--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_staff_check" CHECK ("customers"."membership_id" is null or (not "customers"."is_company" and "customers"."phone" is null and "customers"."email" is null and "customers"."note" is null
        and "customers"."offers_ok_on" is null and "customers"."billing_address" is null and "customers"."tax_number" is null and "customers"."exempt_reason" is null
        and "customers"."erased_at" is null and "customers"."merged_into_id" is null));--> statement-breakpoint
ALTER TABLE "guest_credit_entries" ADD CONSTRAINT "guest_credit_entries_wages_check" CHECK (("guest_credit_entries"."method" is not distinct from 'wages') = ("guest_credit_entries"."pay_run_id" is not null));--> statement-breakpoint
ALTER TABLE "guest_credit_entries" ADD CONSTRAINT "guest_credit_entries_kind_check" CHECK (("guest_credit_entries"."kind" = 'payment' and "guest_credit_entries"."method" in ('bank', 'card', 'cash', 'wages') and "guest_credit_entries"."location_id" is not null and "guest_credit_entries"."reason" is null) or ("guest_credit_entries"."kind" = 'payout' and "guest_credit_entries"."method" in ('bank', 'cash') and "guest_credit_entries"."location_id" is not null and "guest_credit_entries"."reason" is null) or ("guest_credit_entries"."kind" = 'write_off' and "guest_credit_entries"."method" is null and "guest_credit_entries"."reason" is not null));