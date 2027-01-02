CREATE TABLE "customer_merges" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"kept_customer_id" uuid NOT NULL,
	"merged_customer_id" uuid NOT NULL,
	"by_user_id" uuid NOT NULL,
	"by_name" text NOT NULL,
	"bills" integer NOT NULL,
	"owed_minor" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_merges_merged_unique" UNIQUE("merged_customer_id")
);
--> statement-breakpoint
ALTER TABLE "guest_credit_entries" DROP CONSTRAINT "guest_credit_entries_kind_check";--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "merged_into_id" uuid;--> statement-breakpoint
ALTER TABLE "customer_merges" ADD CONSTRAINT "customer_merges_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_merges" ADD CONSTRAINT "customer_merges_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_merges" ADD CONSTRAINT "customer_merges_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_merges" ADD CONSTRAINT "customer_merges_kept_fk" FOREIGN KEY ("kept_customer_id","org_id") REFERENCES "public"."customers"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_merges" ADD CONSTRAINT "customer_merges_merged_fk" FOREIGN KEY ("merged_customer_id","org_id") REFERENCES "public"."customers"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_merged_into_fk" FOREIGN KEY ("merged_into_id","org_id") REFERENCES "public"."customers"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customers_merged_into_idx" ON "customers" USING btree ("merged_into_id") WHERE "customers"."merged_into_id" is not null;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_merged_check" CHECK ("customers"."merged_into_id" is null or ("customers"."merged_into_id" <> "customers"."id" and "customers"."erased_at" is not null));--> statement-breakpoint
ALTER TABLE "guest_credit_entries" ADD CONSTRAINT "guest_credit_entries_kind_check" CHECK (("guest_credit_entries"."kind" = 'payment' and "guest_credit_entries"."method" in ('bank', 'card', 'cash') and "guest_credit_entries"."location_id" is not null and "guest_credit_entries"."reason" is null) or ("guest_credit_entries"."kind" = 'payout' and "guest_credit_entries"."method" in ('bank', 'cash') and "guest_credit_entries"."location_id" is not null and "guest_credit_entries"."reason" is null) or ("guest_credit_entries"."kind" = 'write_off' and "guest_credit_entries"."method" is null and "guest_credit_entries"."reason" is not null));