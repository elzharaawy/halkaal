CREATE TABLE "storefront_hours" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"storefront_id" uuid NOT NULL,
	"weekday" integer,
	"opens_minute" integer,
	"closes_minute" integer,
	"closed_on" date,
	CONSTRAINT "storefront_hours_shape" CHECK (("storefront_hours"."closed_on" is null and "storefront_hours"."weekday" between 0 and 6 and "storefront_hours"."opens_minute" between 0 and 1439
        and "storefront_hours"."closes_minute" between 1 and 1440 and "storefront_hours"."closes_minute" > "storefront_hours"."opens_minute")
        or ("storefront_hours"."closed_on" is not null and "storefront_hours"."weekday" is null and "storefront_hours"."opens_minute" is null and "storefront_hours"."closes_minute" is null))
);
--> statement-breakpoint
CREATE TABLE "storefronts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"published" boolean DEFAULT false NOT NULL,
	"display_name" text NOT NULL,
	"description" text,
	"pickup_lead_minutes" integer DEFAULT 20 NOT NULL,
	"slot_capacity" integer DEFAULT 10 NOT NULL,
	"tips_enabled" boolean DEFAULT false NOT NULL,
	"contact_phone" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "storefronts_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "storefronts_slug_check" CHECK ("storefronts"."slug" ~ '^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,38}[a-z0-9]$'),
	CONSTRAINT "storefronts_lead_check" CHECK ("storefronts"."pickup_lead_minutes" between 5 and 180),
	CONSTRAINT "storefronts_capacity_check" CHECK ("storefronts"."slot_capacity" between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "menu_items" ADD COLUMN "online" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "storefront_hours" ADD CONSTRAINT "storefront_hours_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_hours" ADD CONSTRAINT "storefront_hours_storefront_fk" FOREIGN KEY ("storefront_id","org_id") REFERENCES "public"."storefronts"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefronts" ADD CONSTRAINT "storefronts_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefronts" ADD CONSTRAINT "storefronts_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefronts" ADD CONSTRAINT "storefronts_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "storefront_hours_storefront_idx" ON "storefront_hours" USING btree ("storefront_id");--> statement-breakpoint
CREATE UNIQUE INDEX "storefronts_slug_unique" ON "storefronts" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "storefronts_location_unique" ON "storefronts" USING btree ("location_id");