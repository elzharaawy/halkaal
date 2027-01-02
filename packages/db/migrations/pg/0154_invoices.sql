CREATE TABLE "credit_note_lines" (
	"credit_note_id" uuid NOT NULL,
	"invoice_line_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"qty_milli" bigint NOT NULL,
	"net_minor" bigint NOT NULL,
	"tax_minor" bigint NOT NULL,
	CONSTRAINT "credit_note_lines_pk" PRIMARY KEY("credit_note_id","invoice_line_id"),
	CONSTRAINT "credit_note_lines_amounts_check" CHECK ("credit_note_lines"."qty_milli" > 0 and "credit_note_lines"."net_minor" >= 0 and "credit_note_lines"."tax_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "credit_notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"entry_date" date NOT NULL,
	"reason" text NOT NULL,
	"net_minor" bigint NOT NULL,
	"tax_minor" bigint NOT NULL,
	"total_minor" bigint NOT NULL,
	"line_count" integer NOT NULL,
	"by_user_id" uuid NOT NULL,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_notes_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "credit_notes_number_unique" UNIQUE("business_id","number"),
	CONSTRAINT "credit_notes_amounts_check" CHECK ("credit_notes"."net_minor" >= 0 and "credit_notes"."tax_minor" >= 0 and "credit_notes"."total_minor" > 0 and "credit_notes"."total_minor" = "credit_notes"."net_minor" + "credit_notes"."tax_minor")
);
--> statement-breakpoint
CREATE TABLE "invoice_bills" (
	"invoice_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"order_number" integer NOT NULL,
	"day" date NOT NULL,
	"location_name" text NOT NULL,
	"due_on" date NOT NULL,
	"net_minor" bigint NOT NULL,
	"tax_minor" bigint NOT NULL,
	"total_minor" bigint NOT NULL,
	"taxes" jsonb NOT NULL,
	"live" boolean DEFAULT false NOT NULL,
	CONSTRAINT "invoice_bills_pk" PRIMARY KEY("invoice_id","order_id"),
	CONSTRAINT "invoice_bills_amounts_check" CHECK ("invoice_bills"."net_minor" >= 0 and "invoice_bills"."tax_minor" >= 0 and "invoice_bills"."total_minor" > 0 and "invoice_bills"."total_minor" = "invoice_bills"."net_minor" + "invoice_bills"."tax_minor")
);
--> statement-breakpoint
CREATE TABLE "invoice_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"description" text NOT NULL,
	"account_id" uuid NOT NULL,
	"qty_milli" bigint NOT NULL,
	"unit_price_minor" bigint NOT NULL,
	"discount_ppm" integer,
	"discount_minor" bigint NOT NULL,
	"tax_category_id" uuid,
	"tax_name" text,
	"tax_rate_ppm" integer NOT NULL,
	"net_minor" bigint NOT NULL,
	"tax_minor" bigint NOT NULL,
	"total_minor" bigint NOT NULL,
	CONSTRAINT "invoice_lines_no_unique" UNIQUE("invoice_id","line_no"),
	CONSTRAINT "invoice_lines_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "invoice_lines_no_check" CHECK ("invoice_lines"."line_no" between 1 and 100),
	CONSTRAINT "invoice_lines_qty_check" CHECK ("invoice_lines"."qty_milli" > 0),
	CONSTRAINT "invoice_lines_amounts_check" CHECK ("invoice_lines"."unit_price_minor" >= 0 and "invoice_lines"."discount_minor" >= 0 and "invoice_lines"."net_minor" >= 0 and "invoice_lines"."tax_minor" >= 0
        and "invoice_lines"."total_minor" = "invoice_lines"."net_minor" + "invoice_lines"."tax_minor"),
	CONSTRAINT "invoice_lines_rates_check" CHECK ("invoice_lines"."tax_rate_ppm" between 0 and 1000000 and coalesce("invoice_lines"."discount_ppm", 0) between 0 and 1000000)
);
--> statement-breakpoint
CREATE TABLE "invoice_mails" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"credit_note_id" uuid,
	"to_address" text,
	"status" text DEFAULT 'sending' NOT NULL,
	"by_user_id" uuid NOT NULL,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_mails_status_check" CHECK ("invoice_mails"."status" in ('sending', 'sent', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "invoice_settings" (
	"business_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"how_to_pay" text,
	"due_days" integer,
	"account_id" uuid,
	"first_number" integer DEFAULT 1 NOT NULL,
	"last_invoice_no" integer,
	"last_credit_no" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_settings_numbers_check" CHECK ("invoice_settings"."first_number" >= 1 and coalesce("invoice_settings"."last_invoice_no", "invoice_settings"."first_number") >= "invoice_settings"."first_number"
        and coalesce("invoice_settings"."last_credit_no", 1) >= 1),
	CONSTRAINT "invoice_settings_due_check" CHECK (coalesce("invoice_settings"."due_days", 0) between 0 and 365)
);
--> statement-breakpoint
CREATE TABLE "invoice_settings_changes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"what" text NOT NULL,
	"before" text,
	"after" text,
	"by_user_id" uuid NOT NULL,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"number" integer,
	"entry_date" date,
	"due_on" date,
	"due_days" integer,
	"their_order_no" text,
	"note" text,
	"no_tax" boolean DEFAULT false NOT NULL,
	"exempt_reason" text,
	"exempt_certificate" text,
	"net_minor" bigint NOT NULL,
	"tax_minor" bigint NOT NULL,
	"total_minor" bigint NOT NULL,
	"line_count" integer NOT NULL,
	"printed" jsonb,
	"form_hash" text NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_name" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"issued_by_user_id" uuid,
	"issued_by_name" text,
	"issued_at" timestamp with time zone,
	"closed_by_name" text,
	"closed_at" timestamp with time zone,
	"closed_reason" text,
	CONSTRAINT "invoices_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "invoices_number_unique" UNIQUE("business_id","number"),
	CONSTRAINT "invoices_kind_check" CHECK ("invoices"."kind" in ('sale', 'bills')),
	CONSTRAINT "invoices_status_check" CHECK ("invoices"."status" in ('draft', 'issued', 'discarded') or ("invoices"."status" = 'withdrawn' and "invoices"."kind" = 'bills')),
	CONSTRAINT "invoices_issued_check" CHECK (("invoices"."status" in ('issued', 'withdrawn')) = ("invoices"."number" is not null)
        and ("invoices"."number" is null) = ("invoices"."entry_date" is null) and ("invoices"."number" is null) = ("invoices"."due_on" is null)
        and ("invoices"."number" is null) = ("invoices"."printed" is null) and ("invoices"."number" is null) = ("invoices"."issued_at" is null)
        and ("invoices"."number" is null) = ("invoices"."issued_by_name" is null) and "invoices"."due_on" >= "invoices"."entry_date"),
	CONSTRAINT "invoices_closed_check" CHECK (("invoices"."status" in ('discarded', 'withdrawn')) = ("invoices"."closed_at" is not null)
        and ("invoices"."closed_at" is null) = ("invoices"."closed_by_name" is null)
        and ("invoices"."status" <> 'withdrawn' or "invoices"."closed_reason" is not null)),
	CONSTRAINT "invoices_exempt_check" CHECK (("invoices"."exempt_reason" is null) = ("invoices"."exempt_certificate" is null) and ("invoices"."exempt_reason" is null or "invoices"."no_tax")
        and ("invoices"."number" is null or "invoices"."no_tax" = ("invoices"."exempt_reason" is not null))
        and (not "invoices"."no_tax" or ("invoices"."kind" = 'sale' and "invoices"."tax_minor" = 0))),
	CONSTRAINT "invoices_totals_check" CHECK ("invoices"."net_minor" >= 0 and "invoices"."tax_minor" >= 0 and "invoices"."total_minor" > 0 and "invoices"."total_minor" = "invoices"."net_minor" + "invoices"."tax_minor"),
	CONSTRAINT "invoices_terms_check" CHECK (coalesce("invoices"."due_days", 0) between 0 and 365 and "invoices"."line_count" between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "customers" DROP CONSTRAINT "customers_erased_check";--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "billing_address" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "tax_number" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "exempt_reason" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "exempt_certificate" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "exempt_by_name" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "exempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "credit_note_lines" ADD CONSTRAINT "credit_note_lines_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_note_lines" ADD CONSTRAINT "credit_note_lines_note_fk" FOREIGN KEY ("credit_note_id","org_id") REFERENCES "public"."credit_notes"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_note_lines" ADD CONSTRAINT "credit_note_lines_line_fk" FOREIGN KEY ("invoice_line_id","org_id") REFERENCES "public"."invoice_lines"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_invoice_fk" FOREIGN KEY ("invoice_id","org_id") REFERENCES "public"."invoices"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_bills" ADD CONSTRAINT "invoice_bills_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_bills" ADD CONSTRAINT "invoice_bills_invoice_fk" FOREIGN KEY ("invoice_id","org_id") REFERENCES "public"."invoices"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_bills" ADD CONSTRAINT "invoice_bills_order_fk" FOREIGN KEY ("order_id","org_id") REFERENCES "public"."orders"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_bills" ADD CONSTRAINT "invoice_bills_customer_fk" FOREIGN KEY ("customer_id","org_id") REFERENCES "public"."customers"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_invoice_fk" FOREIGN KEY ("invoice_id","org_id") REFERENCES "public"."invoices"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_account_fk" FOREIGN KEY ("account_id","org_id") REFERENCES "public"."accounts"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_tax_fk" FOREIGN KEY ("tax_category_id","org_id") REFERENCES "public"."tax_categories"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_mails" ADD CONSTRAINT "invoice_mails_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_mails" ADD CONSTRAINT "invoice_mails_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_mails" ADD CONSTRAINT "invoice_mails_invoice_fk" FOREIGN KEY ("invoice_id","org_id") REFERENCES "public"."invoices"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_mails" ADD CONSTRAINT "invoice_mails_credit_note_fk" FOREIGN KEY ("credit_note_id","org_id") REFERENCES "public"."credit_notes"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_settings" ADD CONSTRAINT "invoice_settings_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_settings" ADD CONSTRAINT "invoice_settings_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_settings" ADD CONSTRAINT "invoice_settings_account_fk" FOREIGN KEY ("account_id","org_id") REFERENCES "public"."accounts"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_settings_changes" ADD CONSTRAINT "invoice_settings_changes_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_settings_changes" ADD CONSTRAINT "invoice_settings_changes_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_settings_changes" ADD CONSTRAINT "invoice_settings_changes_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_issued_by_user_id_users_id_fk" FOREIGN KEY ("issued_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_customer_fk" FOREIGN KEY ("customer_id","org_id") REFERENCES "public"."customers"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "credit_note_lines_line_idx" ON "credit_note_lines" USING btree ("invoice_line_id");--> statement-breakpoint
CREATE INDEX "credit_notes_invoice_idx" ON "credit_notes" USING btree ("invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_bills_live_unique" ON "invoice_bills" USING btree ("order_id","customer_id") WHERE "invoice_bills"."live";--> statement-breakpoint
CREATE INDEX "invoice_lines_account_idx" ON "invoice_lines" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "invoice_mails_invoice_idx" ON "invoice_mails" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "invoice_settings_changes_business_idx" ON "invoice_settings_changes" USING btree ("business_id","created_at");--> statement-breakpoint
CREATE INDEX "invoices_customer_idx" ON "invoices" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "invoices_day_idx" ON "invoices" USING btree ("business_id","entry_date");--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_exempt_check" CHECK (("customers"."exempt_reason" is null) = ("customers"."exempt_certificate" is null)
        and ("customers"."exempt_reason" is null) = ("customers"."exempt_by_name" is null) and ("customers"."exempt_reason" is null) = ("customers"."exempt_at" is null));--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_erased_check" CHECK ("customers"."erased_at" is null or ("customers"."phone" is null and "customers"."email" is null and "customers"."note" is null and "customers"."offers_ok_on" is null
        and "customers"."billing_address" is null and "customers"."tax_number" is null and "customers"."exempt_reason" is null));