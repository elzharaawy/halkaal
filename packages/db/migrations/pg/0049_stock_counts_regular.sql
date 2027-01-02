CREATE TABLE "stock_deduction_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"from_day" date NOT NULL,
	"to_day" date NOT NULL,
	"orders" integer NOT NULL,
	"changed" integer NOT NULL,
	"value_minor" bigint NOT NULL,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_deduction_runs_days_check" CHECK ("stock_deduction_runs"."from_day" <= "stock_deduction_runs"."to_day")
);
--> statement-breakpoint
CREATE TABLE "stock_returns" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"stock_item_id" uuid NOT NULL,
	"qty_milli" bigint NOT NULL,
	"value_minor" bigint NOT NULL,
	"note" text,
	"by_name" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_returns_qty_positive" CHECK ("stock_returns"."qty_milli" > 0),
	CONSTRAINT "stock_returns_value_check" CHECK ("stock_returns"."value_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_credits" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"bill_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"reason" text NOT NULL,
	"credit_number" text,
	"stock_item_id" uuid,
	"qty_milli" bigint DEFAULT 0 NOT NULL,
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_credits_amount_check" CHECK ("supplier_credits"."amount_minor" > 0),
	CONSTRAINT "supplier_credits_qty_check" CHECK ("supplier_credits"."qty_milli" >= 0)
);
--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_kind_check";--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD COLUMN "expected_milli" bigint;--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD COLUMN "adjustment_value_minor" bigint;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD COLUMN "scope_area" text;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD COLUMN "scope_category" text;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD COLUMN "submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD COLUMN "submitted_by_name" text;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD COLUMN "approved_by_name" text;--> statement-breakpoint
ALTER TABLE "stock_deduction_runs" ADD CONSTRAINT "stock_deduction_runs_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_deduction_runs" ADD CONSTRAINT "stock_deduction_runs_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_deduction_runs" ADD CONSTRAINT "stock_deduction_runs_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_returns" ADD CONSTRAINT "stock_returns_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_returns" ADD CONSTRAINT "stock_returns_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_returns" ADD CONSTRAINT "stock_returns_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_returns" ADD CONSTRAINT "stock_returns_order_fk" FOREIGN KEY ("order_id","org_id") REFERENCES "public"."orders"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_returns" ADD CONSTRAINT "stock_returns_item_fk" FOREIGN KEY ("stock_item_id","org_id") REFERENCES "public"."stock_items"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_credits" ADD CONSTRAINT "supplier_credits_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_credits" ADD CONSTRAINT "supplier_credits_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_credits" ADD CONSTRAINT "supplier_credits_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_credits" ADD CONSTRAINT "supplier_credits_bill_fk" FOREIGN KEY ("bill_id","org_id") REFERENCES "public"."supplier_bills"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_credits" ADD CONSTRAINT "supplier_credits_item_fk" FOREIGN KEY ("stock_item_id","org_id") REFERENCES "public"."stock_items"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_deduction_runs_location_idx" ON "stock_deduction_runs" USING btree ("location_id","created_at");--> statement-breakpoint
CREATE INDEX "stock_returns_order_idx" ON "stock_returns" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "supplier_credits_bill_idx" ON "supplier_credits" USING btree ("bill_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_counts_regular_open_unique" ON "stock_counts" USING btree ("location_id") WHERE "stock_counts"."kind" = 'regular' and "stock_counts"."status" <> 'posted';--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_scope_category_check" CHECK ("stock_counts"."scope_category" is null or "stock_counts"."scope_category" in ('food', 'beverage', 'packaging'));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_kind_check" CHECK ("stock_movements"."kind" in ('opening', 'receipt', 'sale', 'waste', 'count_gain', 'count_loss', 'transfer_in', 'transfer_out', 'return', 'correction', 'supplier_credit'));