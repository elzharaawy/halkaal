CREATE TABLE "order_moves" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"order_id" uuid NOT NULL,
	"order_number" integer NOT NULL,
	"to_order_id" uuid,
	"to_order_number" integer,
	"from_table_id" uuid,
	"from_table_name" text,
	"to_table_id" uuid,
	"to_table_name" text,
	"from_membership_id" uuid,
	"from_name" text,
	"to_membership_id" uuid,
	"to_name" text,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"approved_by_name" text,
	"content" text NOT NULL,
	"by_membership_id" uuid,
	"by_name" text NOT NULL,
	"device_id" uuid,
	"happened_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_moves_kind_check" CHECK ("order_moves"."kind" in ('table', 'merge', 'items', 'hand_over', 'unlock'))
);
--> statement-breakpoint
ALTER TABLE "kitchen_tickets" ADD COLUMN "split_from_id" uuid;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "protect_waiter_bills" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "carried" jsonb;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "server_membership_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "server_name" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "merged_into" jsonb;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "split_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "receipt_printed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "receipt_print_id" uuid;--> statement-breakpoint
ALTER TABLE "order_moves" ADD CONSTRAINT "order_moves_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_moves" ADD CONSTRAINT "order_moves_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_moves" ADD CONSTRAINT "order_moves_order_fk" FOREIGN KEY ("order_id","org_id") REFERENCES "public"."orders"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_moves" ADD CONSTRAINT "order_moves_to_order_fk" FOREIGN KEY ("to_order_id","org_id") REFERENCES "public"."orders"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_moves" ADD CONSTRAINT "order_moves_by_fk" FOREIGN KEY ("by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_moves_order_idx" ON "order_moves" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "order_moves_to_order_idx" ON "order_moves" USING btree ("to_order_id");--> statement-breakpoint
CREATE INDEX "order_moves_location_idx" ON "order_moves" USING btree ("location_id","happened_at");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_server_fk" FOREIGN KEY ("server_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;