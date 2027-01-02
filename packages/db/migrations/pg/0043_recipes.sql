ALTER TABLE "modifier_options" ADD CONSTRAINT "modifier_options_id_org_unique" UNIQUE("id","org_id");--> statement-breakpoint
CREATE TABLE "recipe_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"recipe_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"stock_item_id" uuid NOT NULL,
	"qty_milli" bigint NOT NULL,
	"waste_ppm" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "recipe_lines_item_unique" UNIQUE("recipe_id","stock_item_id"),
	CONSTRAINT "recipe_lines_qty_check" CHECK ("recipe_lines"."qty_milli" > 0),
	CONSTRAINT "recipe_lines_waste_check" CHECK ("recipe_lines"."waste_ppm" between 0 and 900000)
);
--> statement-breakpoint
CREATE TABLE "recipes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"menu_item_id" uuid,
	"modifier_option_id" uuid,
	"stock_item_id" uuid,
	"valid_from" timestamp with time zone DEFAULT now() NOT NULL,
	"yield_milli" bigint NOT NULL,
	"note" text,
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recipes_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "recipes_one_target" CHECK (num_nonnulls("recipes"."menu_item_id", "recipes"."modifier_option_id", "recipes"."stock_item_id") = 1),
	CONSTRAINT "recipes_yield_check" CHECK ("recipes"."yield_milli" > 0)
);
--> statement-breakpoint
ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_recipe_fk" FOREIGN KEY ("recipe_id","org_id") REFERENCES "public"."recipes"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_item_fk" FOREIGN KEY ("stock_item_id","org_id") REFERENCES "public"."stock_items"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "recipes_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "recipes_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "recipes_menu_item_fk" FOREIGN KEY ("menu_item_id","org_id") REFERENCES "public"."menu_items"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "recipes_modifier_option_fk" FOREIGN KEY ("modifier_option_id","org_id") REFERENCES "public"."modifier_options"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "recipes_stock_item_fk" FOREIGN KEY ("stock_item_id","org_id") REFERENCES "public"."stock_items"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "recipe_lines_recipe_idx" ON "recipe_lines" USING btree ("recipe_id","position");--> statement-breakpoint
CREATE INDEX "recipe_lines_item_idx" ON "recipe_lines" USING btree ("stock_item_id");--> statement-breakpoint
CREATE INDEX "recipes_menu_item_idx" ON "recipes" USING btree ("menu_item_id","valid_from");--> statement-breakpoint
CREATE INDEX "recipes_modifier_option_idx" ON "recipes" USING btree ("modifier_option_id","valid_from");--> statement-breakpoint
CREATE INDEX "recipes_stock_item_idx" ON "recipes" USING btree ("stock_item_id","valid_from");--> statement-breakpoint
CREATE INDEX "recipes_business_idx" ON "recipes" USING btree ("business_id");
