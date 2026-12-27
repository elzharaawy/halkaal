CREATE TABLE "supplier_bill_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"bill_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"description" text NOT NULL,
	"account_id" uuid NOT NULL,
	"qty_milli" bigint NOT NULL,
	"unit_price_minor" bigint NOT NULL,
	"discount_ppm" integer,
	"discount_minor" bigint NOT NULL,
	"tax_rate_ppm" integer NOT NULL,
	"tax_minor" bigint NOT NULL,
	"total_minor" bigint NOT NULL,
	CONSTRAINT "supplier_bill_lines_no_unique" UNIQUE("bill_id","line_no"),
	CONSTRAINT "supplier_bill_lines_bill_unique" UNIQUE("id","bill_id","org_id"),
	CONSTRAINT "supplier_bill_lines_no_check" CHECK ("supplier_bill_lines"."line_no" between 1 and 100),
	CONSTRAINT "supplier_bill_lines_qty_check" CHECK ("supplier_bill_lines"."qty_milli" > 0),
	CONSTRAINT "supplier_bill_lines_amounts_check" CHECK ("supplier_bill_lines"."unit_price_minor" >= 0 and "supplier_bill_lines"."discount_minor" >= 0 and "supplier_bill_lines"."tax_minor" >= 0 and "supplier_bill_lines"."total_minor" >= 0),
	CONSTRAINT "supplier_bill_lines_rates_check" CHECK ("supplier_bill_lines"."tax_rate_ppm" between 0 and 1000000 and coalesce("supplier_bill_lines"."discount_ppm", 0) between 0 and 1000000)
);
--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD COLUMN "line_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD COLUMN "created_by_membership_id" uuid;--> statement-breakpoint
ALTER TABLE "supplier_credits" ADD COLUMN "bill_line_id" uuid;--> statement-breakpoint
ALTER TABLE "supplier_credits" ADD COLUMN "by_membership_id" uuid;--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD COLUMN "by_membership_id" uuid;--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD CONSTRAINT "supplier_bill_lines_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD CONSTRAINT "supplier_bill_lines_bill_fk" FOREIGN KEY ("bill_id","org_id") REFERENCES "public"."supplier_bills"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD CONSTRAINT "supplier_bill_lines_account_fk" FOREIGN KEY ("account_id","org_id") REFERENCES "public"."accounts"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "supplier_bill_lines_account_idx" ON "supplier_bill_lines" USING btree ("account_id");--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_created_by_fk" FOREIGN KEY ("created_by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_credits" ADD CONSTRAINT "supplier_credits_line_fk" FOREIGN KEY ("bill_line_id","bill_id","org_id") REFERENCES "public"."supplier_bill_lines"("id","bill_id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_credits" ADD CONSTRAINT "supplier_credits_by_fk" FOREIGN KEY ("by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_by_fk" FOREIGN KEY ("by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_line_count_check" CHECK ("supplier_bills"."line_count" between 0 and 100);