CREATE TABLE "quotation_answers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"quotation_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"answer" text NOT NULL,
	"name" text,
	"reason" text,
	"recorded_by_user_id" uuid,
	"recorded_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quotation_answers_version_unique" UNIQUE("version_id"),
	CONSTRAINT "quotation_answers_check" CHECK ("quotation_answers"."answer" in ('yes', 'no') and ("quotation_answers"."recorded_by_user_id" is null) = ("quotation_answers"."recorded_by_name" is null))
);
--> statement-breakpoint
CREATE TABLE "quotation_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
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
	CONSTRAINT "quotation_lines_no_unique" UNIQUE("version_id","line_no"),
	CONSTRAINT "quotation_lines_qty_check" CHECK ("quotation_lines"."qty_milli" > 0),
	CONSTRAINT "quotation_lines_amounts_check" CHECK ("quotation_lines"."unit_price_minor" >= 0 and "quotation_lines"."discount_minor" >= 0 and "quotation_lines"."net_minor" >= 0 and "quotation_lines"."tax_minor" >= 0
        and "quotation_lines"."total_minor" = "quotation_lines"."net_minor" + "quotation_lines"."tax_minor")
);
--> statement-breakpoint
CREATE TABLE "quotation_mails" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"to_address" text,
	"status" text DEFAULT 'sending' NOT NULL,
	"by_user_id" uuid NOT NULL,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quotation_mails_status_check" CHECK ("quotation_mails"."status" in ('sending', 'sent', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "quotation_versions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"quotation_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"title" text NOT NULL,
	"note" text,
	"no_tax" boolean DEFAULT false NOT NULL,
	"exempt_reason" text,
	"exempt_certificate" text,
	"net_minor" bigint NOT NULL,
	"tax_minor" bigint NOT NULL,
	"total_minor" bigint NOT NULL,
	"line_count" integer NOT NULL,
	"last_day" date,
	"token_hash" text,
	"printed" jsonb,
	"sent_at" timestamp with time zone,
	"sent_by_user_id" uuid,
	"sent_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quotation_versions_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "quotation_versions_no_unique" UNIQUE("quotation_id","version_no"),
	CONSTRAINT "quotation_versions_token_unique" UNIQUE("token_hash"),
	CONSTRAINT "quotation_versions_sent_check" CHECK (("quotation_versions"."sent_at" is null) = ("quotation_versions"."token_hash" is null) and ("quotation_versions"."sent_at" is null) = ("quotation_versions"."last_day" is null)
        and ("quotation_versions"."sent_at" is null) = ("quotation_versions"."sent_by_name" is null) and ("quotation_versions"."sent_at" is null) = ("quotation_versions"."sent_by_user_id" is null)
        and ("quotation_versions"."sent_at" is not null or "quotation_versions"."printed" is null)),
	CONSTRAINT "quotation_versions_totals_check" CHECK ("quotation_versions"."net_minor" >= 0 and "quotation_versions"."tax_minor" >= 0 and "quotation_versions"."total_minor" > 0 and "quotation_versions"."total_minor" = "quotation_versions"."net_minor" + "quotation_versions"."tax_minor"
        and (not "quotation_versions"."no_tax" or "quotation_versions"."tax_minor" = 0) and "quotation_versions"."line_count" between 1 and 100 and "quotation_versions"."version_no" >= 1),
	CONSTRAINT "quotation_versions_exempt_check" CHECK (("quotation_versions"."exempt_reason" is null) = ("quotation_versions"."exempt_certificate" is null) and ("quotation_versions"."exempt_reason" is null or "quotation_versions"."no_tax"))
);
--> statement-breakpoint
CREATE TABLE "quotations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"number" integer,
	"form_hash" text NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_name" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_by_name" text,
	"closed_at" timestamp with time zone,
	"closed_reason" text,
	CONSTRAINT "quotations_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "quotations_number_unique" UNIQUE("business_id","number"),
	CONSTRAINT "quotations_status_check" CHECK ("quotations"."status" in ('draft', 'sent', 'withdrawn', 'discarded')),
	CONSTRAINT "quotations_number_check" CHECK (("quotations"."status" in ('sent', 'withdrawn')) = ("quotations"."number" is not null)),
	CONSTRAINT "quotations_closed_check" CHECK (("quotations"."status" in ('withdrawn', 'discarded')) = ("quotations"."closed_at" is not null)
        and ("quotations"."closed_at" is null) = ("quotations"."closed_by_name" is null)
        and ("quotations"."status" <> 'withdrawn' or "quotations"."closed_reason" is not null))
);
--> statement-breakpoint
ALTER TABLE "invoice_settings" ADD COLUMN "last_quotation_no" integer;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "quotation_id" uuid;--> statement-breakpoint
ALTER TABLE "quotation_answers" ADD CONSTRAINT "quotation_answers_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_answers" ADD CONSTRAINT "quotation_answers_recorded_by_user_id_users_id_fk" FOREIGN KEY ("recorded_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_answers" ADD CONSTRAINT "quotation_answers_quotation_fk" FOREIGN KEY ("quotation_id","org_id") REFERENCES "public"."quotations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_answers" ADD CONSTRAINT "quotation_answers_version_fk" FOREIGN KEY ("version_id","org_id") REFERENCES "public"."quotation_versions"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_lines" ADD CONSTRAINT "quotation_lines_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_lines" ADD CONSTRAINT "quotation_lines_version_fk" FOREIGN KEY ("version_id","org_id") REFERENCES "public"."quotation_versions"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_lines" ADD CONSTRAINT "quotation_lines_account_fk" FOREIGN KEY ("account_id","org_id") REFERENCES "public"."accounts"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_lines" ADD CONSTRAINT "quotation_lines_tax_fk" FOREIGN KEY ("tax_category_id","org_id") REFERENCES "public"."tax_categories"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_mails" ADD CONSTRAINT "quotation_mails_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_mails" ADD CONSTRAINT "quotation_mails_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_mails" ADD CONSTRAINT "quotation_mails_version_fk" FOREIGN KEY ("version_id","org_id") REFERENCES "public"."quotation_versions"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_versions" ADD CONSTRAINT "quotation_versions_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_versions" ADD CONSTRAINT "quotation_versions_sent_by_user_id_users_id_fk" FOREIGN KEY ("sent_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_versions" ADD CONSTRAINT "quotation_versions_quotation_fk" FOREIGN KEY ("quotation_id","org_id") REFERENCES "public"."quotations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_customer_fk" FOREIGN KEY ("customer_id","org_id") REFERENCES "public"."customers"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "quotation_answers_yes_unique" ON "quotation_answers" USING btree ("quotation_id") WHERE "quotation_answers"."answer" = 'yes';--> statement-breakpoint
CREATE INDEX "quotation_mails_version_idx" ON "quotation_mails" USING btree ("version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quotation_versions_unsent_unique" ON "quotation_versions" USING btree ("quotation_id") WHERE "quotation_versions"."sent_at" is null;--> statement-breakpoint
CREATE INDEX "quotations_customer_idx" ON "quotations" USING btree ("customer_id");--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_quotation_fk" FOREIGN KEY ("quotation_id","org_id") REFERENCES "public"."quotations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_quotation_unique" UNIQUE("quotation_id");