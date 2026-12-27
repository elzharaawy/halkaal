CREATE TABLE "inventory_method_change_venues" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"change_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"put_back_minor" bigint NOT NULL,
	"cost_minor" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory_method_changes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"from_method" text NOT NULL,
	"to_method" text NOT NULL,
	"first_day" date NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"created_by_name" text NOT NULL,
	"by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_by_name" text,
	CONSTRAINT "inventory_method_changes_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "inventory_method_changes_methods_check" CHECK ("inventory_method_changes"."from_method" in ('recipe', 'simple', 'audit') and "inventory_method_changes"."to_method" in ('recipe', 'simple', 'audit') and "inventory_method_changes"."from_method" <> "inventory_method_changes"."to_method"),
	CONSTRAINT "inventory_method_changes_status_check" CHECK ("inventory_method_changes"."status" in ('scheduled', 'applied', 'cancelled', 'missed') and ("inventory_method_changes"."status" = 'scheduled') = ("inventory_method_changes"."ended_at" is null))
);
--> statement-breakpoint
ALTER TABLE "stock_deduction_issues" DROP CONSTRAINT "stock_deduction_issues_kind_check";--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_kind_check";--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "inventory_method" text DEFAULT 'recipe' NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_levels" ADD COLUMN "valued_milli" bigint;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "valued_milli" bigint;--> statement-breakpoint
ALTER TABLE "inventory_method_change_venues" ADD CONSTRAINT "inventory_method_change_venues_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_method_change_venues" ADD CONSTRAINT "inventory_method_change_venues_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_method_change_venues" ADD CONSTRAINT "inventory_method_change_venues_change_fk" FOREIGN KEY ("change_id","org_id") REFERENCES "public"."inventory_method_changes"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_method_changes" ADD CONSTRAINT "inventory_method_changes_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_method_changes" ADD CONSTRAINT "inventory_method_changes_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_method_change_venues_unique" ON "inventory_method_change_venues" USING btree ("change_id","location_id");--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_method_changes_open_unique" ON "inventory_method_changes" USING btree ("business_id") WHERE "inventory_method_changes"."status" = 'scheduled';--> statement-breakpoint
CREATE INDEX "inventory_method_changes_idx" ON "inventory_method_changes" USING btree ("business_id","created_at");--> statement-breakpoint
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_inventory_method" CHECK ("businesses"."inventory_method" in ('recipe', 'simple', 'audit'));--> statement-breakpoint
ALTER TABLE "stock_deduction_issues" ADD CONSTRAINT "stock_deduction_issues_kind_check" CHECK ("stock_deduction_issues"."kind" in ('no_recipe', 'item_archived', 'failed', 'counted_already'));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_kind_check" CHECK ("stock_movements"."kind" in ('opening', 'receipt', 'sale', 'waste', 'count_gain', 'count_loss', 'transfer_in', 'transfer_out', 'return', 'correction', 'supplier_credit', 'place_out', 'place_in', 'to_kitchen', 'audit_cost', 'method_change'));