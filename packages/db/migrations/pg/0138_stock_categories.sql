CREATE TABLE "stock_categories" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_categories_business_unique" UNIQUE("id","business_id","org_id"),
	CONSTRAINT "stock_categories_name_check" CHECK (length("stock_categories"."name") between 1 and 40)
);
--> statement-breakpoint
CREATE TABLE "stock_category_changes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"before" text,
	"after" text,
	"to_category_id" uuid,
	"items" integer DEFAULT 0 NOT NULL,
	"by_name" text NOT NULL,
	"by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_category_changes_kind_check" CHECK ("stock_category_changes"."kind" in ('added', 'renamed', 'archived', 'restored', 'items_moved'))
);
--> statement-breakpoint
ALTER TABLE "stock_items" ADD COLUMN "category_id" uuid;--> statement-breakpoint
ALTER TABLE "stock_categories" ADD CONSTRAINT "stock_categories_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_categories" ADD CONSTRAINT "stock_categories_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_category_changes" ADD CONSTRAINT "stock_category_changes_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_category_changes" ADD CONSTRAINT "stock_category_changes_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_category_changes" ADD CONSTRAINT "stock_category_changes_category_fk" FOREIGN KEY ("category_id","business_id","org_id") REFERENCES "public"."stock_categories"("id","business_id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_category_changes" ADD CONSTRAINT "stock_category_changes_to_fk" FOREIGN KEY ("to_category_id","business_id","org_id") REFERENCES "public"."stock_categories"("id","business_id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_category_changes" ADD CONSTRAINT "stock_category_changes_by_fk" FOREIGN KEY ("by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_categories_name_unique" ON "stock_categories" USING btree ("business_id",lower("name"));--> statement-breakpoint
CREATE INDEX "stock_category_changes_business_idx" ON "stock_category_changes" USING btree ("business_id","created_at");--> statement-breakpoint
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_own_category_fk" FOREIGN KEY ("category_id","business_id","org_id") REFERENCES "public"."stock_categories"("id","business_id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_items_own_category_idx" ON "stock_items" USING btree ("category_id");