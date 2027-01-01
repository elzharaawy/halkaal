CREATE TABLE "floor_rooms" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"area" text NOT NULL,
	"background" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "floor_rooms_area_unique" UNIQUE("location_id","area"),
	CONSTRAINT "floor_rooms_background_check" CHECK ("floor_rooms"."background" in ('plain', 'bar', 'dining', 'pods', 'private', 'garden', 'terrace')),
	CONSTRAINT "floor_rooms_description_check" CHECK (char_length("floor_rooms"."description") <= 60)
);
--> statement-breakpoint
ALTER TABLE "floor_rooms" ADD CONSTRAINT "floor_rooms_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "floor_rooms" ADD CONSTRAINT "floor_rooms_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "floor_rooms" ADD CONSTRAINT "floor_rooms_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;