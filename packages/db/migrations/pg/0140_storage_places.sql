-- stock_movements.place_id gets its NOT NULL in 0141, once every movement has its place.
CREATE TABLE "station_places" (
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"place_id" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "station_places_pk" PRIMARY KEY("location_id","station_id")
);
--> statement-breakpoint
CREATE TABLE "stock_place_levels" (
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"place_id" uuid NOT NULL,
	"stock_item_id" uuid NOT NULL,
	"qty_milli" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_place_levels_pk" PRIMARY KEY("place_id","stock_item_id")
);
--> statement-breakpoint
CREATE TABLE "stock_place_move_lines" (
	"org_id" uuid NOT NULL,
	"move_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"stock_item_id" uuid NOT NULL,
	"qty_milli" bigint NOT NULL,
	CONSTRAINT "stock_place_move_lines_pk" PRIMARY KEY("move_id","stock_item_id"),
	CONSTRAINT "stock_place_move_lines_qty_check" CHECK ("stock_place_move_lines"."qty_milli" > 0)
);
--> statement-breakpoint
CREATE TABLE "stock_place_moves" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"from_place_id" uuid NOT NULL,
	"to_place_id" uuid NOT NULL,
	"note" text,
	"by_name" text NOT NULL,
	"by_membership_id" uuid,
	"occurred_at" timestamp with time zone NOT NULL,
	CONSTRAINT "stock_place_moves_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "stock_place_moves_places_check" CHECK ("stock_place_moves"."from_place_id" <> "stock_place_moves"."to_place_id")
);
--> statement-breakpoint
CREATE TABLE "storage_place_changes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"place_id" uuid,
	"kind" text NOT NULL,
	"before" text,
	"after" text,
	"station" text,
	"by_name" text NOT NULL,
	"by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "storage_place_changes_kind_check" CHECK ("storage_place_changes"."kind" in ('added', 'renamed', 'kind_changed', 'archived', 'restored', 'receiving_set', 'sales_set', 'station_set'))
);
--> statement-breakpoint
CREATE TABLE "storage_places" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'store' NOT NULL,
	"is_receiving" boolean DEFAULT false NOT NULL,
	"is_sales_default" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "storage_places_location_unique" UNIQUE("id","location_id","org_id"),
	CONSTRAINT "storage_places_name_check" CHECK (length("storage_places"."name") between 1 and 40),
	CONSTRAINT "storage_places_kind_check" CHECK ("storage_places"."kind" in ('store', 'kitchen')),
	CONSTRAINT "storage_places_marked_active" CHECK ("storage_places"."is_active" or not ("storage_places"."is_receiving" or "storage_places"."is_sales_default"))
);
--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_kind_check";--> statement-breakpoint
DROP INDEX "stock_counts_regular_open_unique";--> statement-breakpoint
DROP INDEX "stock_movements_source_unique";--> statement-breakpoint
ALTER TABLE "stock_counts" ADD COLUMN "place_id" uuid;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "place_id" uuid;--> statement-breakpoint
ALTER TABLE "station_places" ADD CONSTRAINT "station_places_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "station_places" ADD CONSTRAINT "station_places_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "station_places" ADD CONSTRAINT "station_places_station_fk" FOREIGN KEY ("station_id","org_id") REFERENCES "public"."kitchen_stations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "station_places" ADD CONSTRAINT "station_places_place_fk" FOREIGN KEY ("place_id","location_id","org_id") REFERENCES "public"."storage_places"("id","location_id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_place_levels" ADD CONSTRAINT "stock_place_levels_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_place_levels" ADD CONSTRAINT "stock_place_levels_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_place_levels" ADD CONSTRAINT "stock_place_levels_place_fk" FOREIGN KEY ("place_id","location_id","org_id") REFERENCES "public"."storage_places"("id","location_id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_place_levels" ADD CONSTRAINT "stock_place_levels_item_fk" FOREIGN KEY ("stock_item_id","org_id") REFERENCES "public"."stock_items"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_place_move_lines" ADD CONSTRAINT "stock_place_move_lines_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_place_move_lines" ADD CONSTRAINT "stock_place_move_lines_move_fk" FOREIGN KEY ("move_id","org_id") REFERENCES "public"."stock_place_moves"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_place_move_lines" ADD CONSTRAINT "stock_place_move_lines_item_fk" FOREIGN KEY ("stock_item_id","org_id") REFERENCES "public"."stock_items"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_place_moves" ADD CONSTRAINT "stock_place_moves_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_place_moves" ADD CONSTRAINT "stock_place_moves_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_place_moves" ADD CONSTRAINT "stock_place_moves_from_fk" FOREIGN KEY ("from_place_id","location_id","org_id") REFERENCES "public"."storage_places"("id","location_id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_place_moves" ADD CONSTRAINT "stock_place_moves_to_fk" FOREIGN KEY ("to_place_id","location_id","org_id") REFERENCES "public"."storage_places"("id","location_id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_place_changes" ADD CONSTRAINT "storage_place_changes_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_place_changes" ADD CONSTRAINT "storage_place_changes_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_place_changes" ADD CONSTRAINT "storage_place_changes_place_fk" FOREIGN KEY ("place_id","location_id","org_id") REFERENCES "public"."storage_places"("id","location_id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_places" ADD CONSTRAINT "storage_places_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_places" ADD CONSTRAINT "storage_places_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_places" ADD CONSTRAINT "storage_places_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_place_levels_location_idx" ON "stock_place_levels" USING btree ("location_id","stock_item_id");--> statement-breakpoint
CREATE INDEX "stock_place_moves_idx" ON "stock_place_moves" USING btree ("location_id","occurred_at");--> statement-breakpoint
CREATE INDEX "storage_place_changes_idx" ON "storage_place_changes" USING btree ("location_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "storage_places_name_unique" ON "storage_places" USING btree ("location_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "storage_places_receiving_unique" ON "storage_places" USING btree ("location_id") WHERE "storage_places"."is_receiving";--> statement-breakpoint
CREATE UNIQUE INDEX "storage_places_sales_unique" ON "storage_places" USING btree ("location_id") WHERE "storage_places"."is_sales_default";--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_place_fk" FOREIGN KEY ("place_id","location_id","org_id") REFERENCES "public"."storage_places"("id","location_id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_place_fk" FOREIGN KEY ("place_id","location_id","org_id") REFERENCES "public"."storage_places"("id","location_id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_counts_regular_open_unique" ON "stock_counts" USING btree ("location_id","place_id") WHERE "stock_counts"."kind" = 'regular' and "stock_counts"."status" <> 'posted';--> statement-breakpoint
CREATE UNIQUE INDEX "stock_movements_source_unique" ON "stock_movements" USING btree ("location_id","place_id","stock_item_id","source_type","source_id");--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_kind_check" CHECK ("stock_movements"."kind" in ('opening', 'receipt', 'sale', 'waste', 'count_gain', 'count_loss', 'transfer_in', 'transfer_out', 'return', 'correction', 'supplier_credit', 'place_out', 'place_in'));