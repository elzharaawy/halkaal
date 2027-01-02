CREATE TABLE "stock_transfers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"from_location_id" uuid NOT NULL,
	"to_location_id" uuid NOT NULL,
	"stock_item_id" uuid NOT NULL,
	"qty_milli" bigint NOT NULL,
	"value_minor" bigint NOT NULL,
	"note" text,
	"by_name" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_transfers_two_places" CHECK ("stock_transfers"."from_location_id" <> "stock_transfers"."to_location_id"),
	CONSTRAINT "stock_transfers_qty_positive" CHECK ("stock_transfers"."qty_milli" > 0),
	CONSTRAINT "stock_transfers_value_check" CHECK ("stock_transfers"."value_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_waste" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"stock_item_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"qty_milli" bigint NOT NULL,
	"value_minor" bigint NOT NULL,
	"note" text,
	"logged_by_name" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_waste_reason_check" CHECK ("stock_waste"."reason" in ('spoiled', 'dropped', 'overproduced', 'staff_meal', 'other')),
	CONSTRAINT "stock_waste_qty_positive" CHECK ("stock_waste"."qty_milli" > 0),
	CONSTRAINT "stock_waste_value_check" CHECK ("stock_waste"."value_minor" >= 0)
);
--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_from_fk" FOREIGN KEY ("from_location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_to_fk" FOREIGN KEY ("to_location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_item_fk" FOREIGN KEY ("stock_item_id","org_id") REFERENCES "public"."stock_items"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_waste" ADD CONSTRAINT "stock_waste_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_waste" ADD CONSTRAINT "stock_waste_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_waste" ADD CONSTRAINT "stock_waste_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_waste" ADD CONSTRAINT "stock_waste_item_fk" FOREIGN KEY ("stock_item_id","org_id") REFERENCES "public"."stock_items"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_transfers_from_idx" ON "stock_transfers" USING btree ("from_location_id","occurred_at");--> statement-breakpoint
CREATE INDEX "stock_transfers_to_idx" ON "stock_transfers" USING btree ("to_location_id","occurred_at");--> statement-breakpoint
CREATE INDEX "stock_waste_location_idx" ON "stock_waste" USING btree ("location_id","occurred_at");