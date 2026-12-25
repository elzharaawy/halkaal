ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_id_org_unique" UNIQUE("id","org_id");--> statement-breakpoint
CREATE TABLE "bank_deposits" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"entry_date" date NOT NULL,
	"reference" text,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"undone_at" timestamp with time zone,
	"undone_by_name" text,
	"undone_reason" text,
	"location_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"shift_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	CONSTRAINT "bank_deposits_amount_check" CHECK ("bank_deposits"."amount_minor" > 0)
);--> statement-breakpoint
CREATE TABLE "bank_statement_lines" (
	"line_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"statement_id" uuid NOT NULL
);--> statement-breakpoint
CREATE TABLE "bank_statements" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"statement_date" date NOT NULL,
	"balance_minor" bigint NOT NULL,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_statements_id_org_unique" UNIQUE("id","org_id")
);--> statement-breakpoint
CREATE TABLE "card_settlements" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"entry_date" date NOT NULL,
	"reference" text,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"undone_at" timestamp with time zone,
	"undone_by_name" text,
	"undone_reason" text,
	"location_id" uuid NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"covers_from" date NOT NULL,
	"covers_to" date NOT NULL,
	"gross_minor" bigint NOT NULL,
	"fees_minor" bigint NOT NULL,
	CONSTRAINT "card_settlements_amounts_check" CHECK ("card_settlements"."gross_minor" > 0 AND "card_settlements"."fees_minor" >= 0 AND "card_settlements"."fees_minor" <= "card_settlements"."gross_minor"),
	CONSTRAINT "card_settlements_span_check" CHECK ("card_settlements"."covers_from" <= "card_settlements"."covers_to")
);--> statement-breakpoint
CREATE TABLE "tax_payments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"entry_date" date NOT NULL,
	"reference" text,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"undone_at" timestamp with time zone,
	"undone_by_name" text,
	"undone_reason" text,
	"month" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	CONSTRAINT "tax_payments_amount_check" CHECK ("tax_payments"."amount_minor" > 0),
	CONSTRAINT "tax_payments_month_check" CHECK ("tax_payments"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);--> statement-breakpoint
CREATE TABLE "tip_payouts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"entry_date" date NOT NULL,
	"reference" text,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"undone_at" timestamp with time zone,
	"undone_by_name" text,
	"undone_reason" text,
	"location_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"staff_name" text NOT NULL,
	"method" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"cash_movement_id" uuid,
	CONSTRAINT "tip_payouts_amount_check" CHECK ("tip_payouts"."amount_minor" > 0),
	CONSTRAINT "tip_payouts_method_check" CHECK (("tip_payouts"."method" = 'cash' AND "tip_payouts"."cash_movement_id" IS NOT NULL) OR ("tip_payouts"."method" = 'bank' AND "tip_payouts"."cash_movement_id" IS NULL))
);--> statement-breakpoint
ALTER TABLE "bank_deposits" ADD CONSTRAINT "bank_deposits_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_deposits" ADD CONSTRAINT "bank_deposits_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_deposits" ADD CONSTRAINT "bank_deposits_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_line_fk" FOREIGN KEY ("line_id","org_id") REFERENCES "public"."journal_lines"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_statement_fk" FOREIGN KEY ("statement_id","org_id") REFERENCES "public"."bank_statements"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_settlements" ADD CONSTRAINT "card_settlements_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_settlements" ADD CONSTRAINT "card_settlements_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_settlements" ADD CONSTRAINT "card_settlements_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_payments" ADD CONSTRAINT "tax_payments_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_payments" ADD CONSTRAINT "tax_payments_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_payouts" ADD CONSTRAINT "tip_payouts_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_payouts" ADD CONSTRAINT "tip_payouts_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_payouts" ADD CONSTRAINT "tip_payouts_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_payouts" ADD CONSTRAINT "tip_payouts_membership_fk" FOREIGN KEY ("membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_payouts" ADD CONSTRAINT "tip_payouts_cash_movement_fk" FOREIGN KEY ("cash_movement_id","org_id") REFERENCES "public"."cash_movements"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bank_deposits_business_idx" ON "bank_deposits" USING btree ("business_id","entry_date");--> statement-breakpoint
CREATE INDEX "bank_statement_lines_statement_idx" ON "bank_statement_lines" USING btree ("statement_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_statements_day_unique" ON "bank_statements" USING btree ("business_id","statement_date");--> statement-breakpoint
CREATE INDEX "card_settlements_business_idx" ON "card_settlements" USING btree ("business_id","entry_date");--> statement-breakpoint
CREATE INDEX "tax_payments_business_idx" ON "tax_payments" USING btree ("business_id","month");--> statement-breakpoint
CREATE INDEX "tip_payouts_location_idx" ON "tip_payouts" USING btree ("location_id","entry_date");
