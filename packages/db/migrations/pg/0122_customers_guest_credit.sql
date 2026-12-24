CREATE TABLE "customers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_company" boolean DEFAULT false NOT NULL,
	"phone" text,
	"email" text,
	"note" text,
	"consent_on" date NOT NULL,
	"offers_ok_on" date,
	"added_by_name" text NOT NULL,
	"erased_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "customers_erased_check" CHECK ("customers"."erased_at" is null or ("customers"."phone" is null and "customers"."email" is null and "customers"."note" is null and "customers"."offers_ok_on" is null))
);
--> statement-breakpoint
CREATE TABLE "guest_accounts" (
	"customer_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"limit_minor" bigint NOT NULL,
	"due_days" integer NOT NULL,
	"held_at" timestamp with time zone,
	"held_by_name" text,
	"hold_reason" text,
	"opened_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guest_accounts_terms_check" CHECK ("guest_accounts"."limit_minor" >= 0 and "guest_accounts"."due_days" between 0 and 365),
	CONSTRAINT "guest_accounts_hold_check" CHECK (("guest_accounts"."held_at" is null) = ("guest_accounts"."held_by_name" is null) and ("guest_accounts"."held_at" is null) = ("guest_accounts"."hold_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "guest_credit_entries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"entry_date" date NOT NULL,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"undone_at" timestamp with time zone,
	"undone_by_name" text,
	"undone_reason" text,
	"reference" text,
	"customer_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"method" text,
	"location_id" uuid,
	"cash_movement_id" uuid,
	"reason" text,
	CONSTRAINT "guest_credit_entries_amount_check" CHECK ("guest_credit_entries"."amount_minor" > 0),
	CONSTRAINT "guest_credit_entries_kind_check" CHECK (("guest_credit_entries"."kind" = 'payment' and "guest_credit_entries"."method" in ('bank', 'card', 'cash') and "guest_credit_entries"."location_id" is not null and "guest_credit_entries"."reason" is null) or ("guest_credit_entries"."kind" = 'write_off' and "guest_credit_entries"."method" is null and "guest_credit_entries"."reason" is not null)),
	CONSTRAINT "guest_credit_entries_cash_check" CHECK (("guest_credit_entries"."method" = 'cash') is not distinct from ("guest_credit_entries"."cash_movement_id" is not null) or ("guest_credit_entries"."method" is null and "guest_credit_entries"."cash_movement_id" is null))
);
--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_method_check";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_cash_change";--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "credit_limit_minor" bigint DEFAULT 20000 NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "credit_due_days" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "credit_hold_days" integer DEFAULT 30;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "customer_id" uuid;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "customer_id" uuid;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "due_on" date;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_accounts" ADD CONSTRAINT "guest_accounts_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_accounts" ADD CONSTRAINT "guest_accounts_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_accounts" ADD CONSTRAINT "guest_accounts_customer_fk" FOREIGN KEY ("customer_id","org_id") REFERENCES "public"."customers"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_credit_entries" ADD CONSTRAINT "guest_credit_entries_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_credit_entries" ADD CONSTRAINT "guest_credit_entries_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_credit_entries" ADD CONSTRAINT "guest_credit_entries_customer_fk" FOREIGN KEY ("customer_id","org_id") REFERENCES "public"."customers"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_credit_entries" ADD CONSTRAINT "guest_credit_entries_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_credit_entries" ADD CONSTRAINT "guest_credit_entries_cash_fk" FOREIGN KEY ("cash_movement_id","org_id") REFERENCES "public"."cash_movements"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customers_business_idx" ON "customers" USING btree ("business_id","name");--> statement-breakpoint
CREATE INDEX "guest_accounts_business_idx" ON "guest_accounts" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "guest_credit_entries_customer_idx" ON "guest_credit_entries" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "guest_credit_entries_business_idx" ON "guest_credit_entries" USING btree ("business_id","entry_date");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_fk" FOREIGN KEY ("customer_id","org_id") REFERENCES "public"."customers"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_customer_fk" FOREIGN KEY ("customer_id","org_id") REFERENCES "public"."customers"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orders_customer_idx" ON "orders" USING btree ("customer_id") WHERE "orders"."customer_id" is not null;--> statement-breakpoint
CREATE INDEX "payments_customer_idx" ON "payments" USING btree ("customer_id") WHERE "payments"."customer_id" is not null;--> statement-breakpoint
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_guest_credit" CHECK ("businesses"."credit_limit_minor" >= 0 AND "businesses"."credit_due_days" BETWEEN 0 AND 365 AND "businesses"."credit_hold_days" BETWEEN 1 AND 365);--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_account_check" CHECK (("payments"."method" = 'account') = ("payments"."customer_id" is not null) and ("payments"."method" = 'account' and "payments"."kind" = 'payment') = ("payments"."due_on" is not null) and ("payments"."method" <> 'account' or "payments"."kind" = 'refund' or "payments"."tip_minor" = 0));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_method_check" CHECK ("payments"."method" in ('cash', 'card', 'account'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_cash_change" CHECK (("payments"."kind" = 'refund' and "payments"."tendered_minor" is null and "payments"."change_minor" = 0) or ("payments"."kind" = 'payment' and "payments"."method" = 'cash' and "payments"."tendered_minor" is not null and "payments"."tendered_minor" = "payments"."amount_minor" + "payments"."tip_minor" + "payments"."change_minor" and "payments"."change_minor" >= 0) or ("payments"."kind" = 'payment' and "payments"."method" in ('card', 'account') and "payments"."tendered_minor" is null and "payments"."change_minor" = 0));