CREATE TABLE "photos" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"content_type" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"full" "bytea" NOT NULL,
	"thumb" "bytea",
	"raster" "bytea",
	"raster_width" integer,
	"raster_height" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "photos_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "photos_kind" CHECK ("photos"."kind" IN ('menu', 'logo'))
);
--> statement-breakpoint
CREATE TABLE "printer_commands" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"printer_id" uuid NOT NULL,
	"printer_name" text NOT NULL,
	"printer" jsonb,
	"status" text DEFAULT 'waiting' NOT NULL,
	"detail" text,
	"requested_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "receipt_footer" text;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "receipt_show_address" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "receipt_show_tax_number" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "receipt_logo_id" uuid;--> statement-breakpoint
ALTER TABLE "menu_items" ADD COLUMN "photo_id" uuid;--> statement-breakpoint
ALTER TABLE "relay_streams" ADD COLUMN "printers" jsonb;--> statement-breakpoint
ALTER TABLE "relay_streams" ADD COLUMN "printers_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "photos" ADD CONSTRAINT "photos_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photos" ADD CONSTRAINT "photos_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "printer_commands" ADD CONSTRAINT "printer_commands_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "printer_commands" ADD CONSTRAINT "printer_commands_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "printer_commands_location_idx" ON "printer_commands" USING btree ("location_id","created_at");--> statement-breakpoint
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_photo_fk" FOREIGN KEY ("photo_id","org_id") REFERENCES "public"."photos"("id","org_id") ON DELETE no action ON UPDATE no action;