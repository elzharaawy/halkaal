CREATE TABLE "online_orders" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"storefront_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"request_hash" text NOT NULL,
	"status_token_hash" text NOT NULL,
	"guest_name" text NOT NULL,
	"guest_phone" text NOT NULL,
	"note" text,
	"pickup_at" timestamp with time zone NOT NULL,
	"lines" jsonb NOT NULL,
	"subtotal_minor" bigint NOT NULL,
	"tax_minor" bigint NOT NULL,
	"total_minor" bigint NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"order_id" uuid,
	"decided_at" timestamp with time zone,
	"decided_by_membership_id" uuid,
	"decided_by_name" text,
	"reject_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "online_orders_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "online_orders_status_check" CHECK ("online_orders"."status" in ('pending', 'accepted', 'rejected', 'expired')),
	CONSTRAINT "online_orders_shape" CHECK (("online_orders"."status" = 'accepted') = ("online_orders"."order_id" is not null)
        and ("online_orders"."status" = 'rejected') = ("online_orders"."reject_reason" is not null)
        and ("online_orders"."status" = 'pending') = ("online_orders"."decided_at" is null)),
	CONSTRAINT "online_orders_totals_check" CHECK ("online_orders"."subtotal_minor" >= 0 and "online_orders"."tax_minor" >= 0 and "online_orders"."total_minor" = "online_orders"."subtotal_minor" + "online_orders"."tax_minor")
);
--> statement-breakpoint
ALTER TABLE "storefronts" ADD COLUMN "paused_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "online_orders" ADD CONSTRAINT "online_orders_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "online_orders" ADD CONSTRAINT "online_orders_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "online_orders" ADD CONSTRAINT "online_orders_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "online_orders" ADD CONSTRAINT "online_orders_storefront_fk" FOREIGN KEY ("storefront_id","org_id") REFERENCES "public"."storefronts"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "online_orders" ADD CONSTRAINT "online_orders_order_fk" FOREIGN KEY ("order_id","org_id") REFERENCES "public"."orders"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "online_orders" ADD CONSTRAINT "online_orders_decided_by_fk" FOREIGN KEY ("decided_by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "online_orders_idempotency_unique" ON "online_orders" USING btree ("storefront_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "online_orders_token_unique" ON "online_orders" USING btree ("status_token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "online_orders_order_unique" ON "online_orders" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "online_orders_location_idx" ON "online_orders" USING btree ("location_id","created_at");--> statement-breakpoint
CREATE INDEX "online_orders_phone_idx" ON "online_orders" USING btree ("location_id","guest_phone");--> statement-breakpoint
CREATE INDEX "online_orders_pending_idx" ON "online_orders" USING btree ("expires_at") WHERE "online_orders"."status" = 'pending';