CREATE TABLE "storefront_changes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"storefront_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"turned_on" boolean NOT NULL,
	"by_membership_id" uuid NOT NULL,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "storefront_changes_kind_check" CHECK ("storefront_changes"."kind" in ('pickup_orders', 'table_orders'))
);
--> statement-breakpoint
CREATE TABLE "table_codes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"table_id" uuid NOT NULL,
	"code" text NOT NULL,
	"made_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"replaced_at" timestamp with time zone,
	"replaced_by_name" text,
	CONSTRAINT "table_codes_code_check" CHECK ("table_codes"."code" ~ '^[A-Za-z0-9_-]{22}$'),
	CONSTRAINT "table_codes_replaced_check" CHECK (("table_codes"."replaced_at" is null) = ("table_codes"."replaced_by_name" is null))
);
--> statement-breakpoint
CREATE TABLE "table_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"storefront_id" uuid NOT NULL,
	"table_id" uuid NOT NULL,
	"table_name" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"request_hash" text NOT NULL,
	"status_token_hash" text NOT NULL,
	"lines" jsonb NOT NULL,
	"subtotal_minor" bigint NOT NULL,
	"tax_minor" bigint NOT NULL,
	"total_minor" bigint NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"order_id" uuid,
	"relay_claim_id" uuid,
	"decided_at" timestamp with time zone,
	"decided_by_membership_id" uuid,
	"decided_by_name" text,
	"reject_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "table_requests_status_check" CHECK ("table_requests"."status" in ('pending', 'accepted', 'rejected', 'expired')),
	CONSTRAINT "table_requests_shape" CHECK (("table_requests"."status" = 'accepted') = ("table_requests"."order_id" is not null or "table_requests"."relay_claim_id" is not null)
        and ("table_requests"."status" = 'rejected') = ("table_requests"."reject_reason" is not null)
        and ("table_requests"."status" = 'pending') = ("table_requests"."decided_at" is null)
        and ("table_requests"."status" in ('accepted', 'rejected')) = ("table_requests"."decided_by_name" is not null)),
	CONSTRAINT "table_requests_totals_check" CHECK ("table_requests"."subtotal_minor" >= 0 and "table_requests"."tax_minor" >= 0 and "table_requests"."total_minor" = "table_requests"."subtotal_minor" + "table_requests"."tax_minor")
);
--> statement-breakpoint
ALTER TABLE "storefronts" ADD COLUMN "pickup_orders" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "storefronts" ADD COLUMN "table_orders" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "storefronts" ADD COLUMN "table_paused_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "storefront_changes" ADD CONSTRAINT "storefront_changes_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_changes" ADD CONSTRAINT "storefront_changes_storefront_fk" FOREIGN KEY ("storefront_id","org_id") REFERENCES "public"."storefronts"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_changes" ADD CONSTRAINT "storefront_changes_by_fk" FOREIGN KEY ("by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "table_codes" ADD CONSTRAINT "table_codes_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "table_codes" ADD CONSTRAINT "table_codes_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "table_codes" ADD CONSTRAINT "table_codes_table_fk" FOREIGN KEY ("table_id","org_id") REFERENCES "public"."dining_tables"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "table_requests" ADD CONSTRAINT "table_requests_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "table_requests" ADD CONSTRAINT "table_requests_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "table_requests" ADD CONSTRAINT "table_requests_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "table_requests" ADD CONSTRAINT "table_requests_storefront_fk" FOREIGN KEY ("storefront_id","org_id") REFERENCES "public"."storefronts"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "table_requests" ADD CONSTRAINT "table_requests_table_fk" FOREIGN KEY ("table_id","org_id") REFERENCES "public"."dining_tables"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "table_requests" ADD CONSTRAINT "table_requests_order_fk" FOREIGN KEY ("order_id","org_id") REFERENCES "public"."orders"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "table_requests" ADD CONSTRAINT "table_requests_decided_by_fk" FOREIGN KEY ("decided_by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "storefront_changes_storefront_idx" ON "storefront_changes" USING btree ("storefront_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "table_codes_code_unique" ON "table_codes" USING btree ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "table_codes_current_unique" ON "table_codes" USING btree ("table_id") WHERE "table_codes"."replaced_at" is null;--> statement-breakpoint
CREATE INDEX "table_codes_location_idx" ON "table_codes" USING btree ("location_id");--> statement-breakpoint
CREATE UNIQUE INDEX "table_requests_idempotency_unique" ON "table_requests" USING btree ("storefront_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "table_requests_token_unique" ON "table_requests" USING btree ("status_token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "table_requests_claim_unique" ON "table_requests" USING btree ("relay_claim_id");--> statement-breakpoint
CREATE UNIQUE INDEX "table_requests_waiting_unique" ON "table_requests" USING btree ("table_id") WHERE "table_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "table_requests_location_idx" ON "table_requests" USING btree ("location_id","created_at");--> statement-breakpoint
CREATE INDEX "table_requests_table_idx" ON "table_requests" USING btree ("table_id","created_at");--> statement-breakpoint
CREATE INDEX "table_requests_order_idx" ON "table_requests" USING btree ("order_id");