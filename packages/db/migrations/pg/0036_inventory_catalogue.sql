CREATE TABLE "stock_item_units" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"stock_item_id" uuid NOT NULL,
	"name" text NOT NULL,
	"factor_milli" bigint NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_item_units_item_name_unique" UNIQUE("stock_item_id","name"),
	CONSTRAINT "stock_item_units_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "stock_item_units_factor_check" CHECK ("stock_item_units"."factor_milli" > 0)
);
--> statement-breakpoint
CREATE TABLE "stock_items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"name" text NOT NULL,
	"sku" text,
	"category" text NOT NULL,
	"base_unit" text NOT NULL,
	"par_milli" bigint,
	"is_active" boolean DEFAULT true NOT NULL,
	"is_prepared" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_items_business_name_unique" UNIQUE("business_id","name"),
	CONSTRAINT "stock_items_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "stock_items_category_check" CHECK ("stock_items"."category" in ('food', 'beverage', 'packaging')),
	CONSTRAINT "stock_items_base_unit_check" CHECK ("stock_items"."base_unit" in ('g', 'ml', 'each')),
	CONSTRAINT "stock_items_par_check" CHECK ("stock_items"."par_milli" is null or "stock_items"."par_milli" >= 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"stock_item_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"supplier_sku" text,
	"last_price_minor" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_items_unique" UNIQUE("supplier_id","stock_item_id","unit_id"),
	CONSTRAINT "supplier_items_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "supplier_items_price_check" CHECK ("supplier_items"."last_price_minor" is null or "supplier_items"."last_price_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "suppliers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"name" text NOT NULL,
	"contact_name" text,
	"email" text,
	"phone" text,
	"payment_terms_days" integer DEFAULT 14 NOT NULL,
	"notes" text,
	"expense_only" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suppliers_business_name_unique" UNIQUE("business_id","name"),
	CONSTRAINT "suppliers_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "suppliers_terms_check" CHECK ("suppliers"."payment_terms_days" between 0 and 365)
);
--> statement-breakpoint
ALTER TABLE "stock_item_units" ADD CONSTRAINT "stock_item_units_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_item_units" ADD CONSTRAINT "stock_item_units_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_item_units" ADD CONSTRAINT "stock_item_units_item_fk" FOREIGN KEY ("stock_item_id","org_id") REFERENCES "public"."stock_items"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_items" ADD CONSTRAINT "supplier_items_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_items" ADD CONSTRAINT "supplier_items_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_items" ADD CONSTRAINT "supplier_items_supplier_fk" FOREIGN KEY ("supplier_id","org_id") REFERENCES "public"."suppliers"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_items" ADD CONSTRAINT "supplier_items_stock_item_fk" FOREIGN KEY ("stock_item_id","org_id") REFERENCES "public"."stock_items"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_items" ADD CONSTRAINT "supplier_items_unit_fk" FOREIGN KEY ("unit_id","org_id") REFERENCES "public"."stock_item_units"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_item_units_default_unique" ON "stock_item_units" USING btree ("stock_item_id") WHERE "stock_item_units"."is_default";--> statement-breakpoint
CREATE INDEX "stock_items_business_idx" ON "stock_items" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "supplier_items_item_idx" ON "supplier_items" USING btree ("stock_item_id");