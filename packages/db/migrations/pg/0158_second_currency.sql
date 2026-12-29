CREATE TABLE "currency_rates" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"enabled" boolean NOT NULL,
	"currency" text NOT NULL,
	"rate_milli" bigint,
	"step" integer NOT NULL,
	"rate_set_at" timestamp with time zone,
	"rate_set_by" text,
	"by_membership_id" uuid NOT NULL,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "currency_rates_currency_check" CHECK ("currency_rates"."currency" = 'SOS'),
	CONSTRAINT "currency_rates_rate_check" CHECK ("currency_rates"."rate_milli" is not null and "currency_rates"."rate_milli" between 1 and 1000000000 and "currency_rates"."rate_set_at" is not null and "currency_rates"."rate_set_by" is not null
        or "currency_rates"."rate_milli" is null and "currency_rates"."rate_set_at" is null and not "currency_rates"."enabled"),
	CONSTRAINT "currency_rates_step_check" CHECK ("currency_rates"."step" in (1, 10, 50, 100, 500, 1000, 5000)),
	CONSTRAINT "currency_rates_seq_check" CHECK ("currency_rates"."seq" >= 1)
);
--> statement-breakpoint
CREATE TABLE "receipt_rates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"currency" text NOT NULL,
	"rate_milli" bigint NOT NULL,
	"step" integer NOT NULL,
	"source" text NOT NULL,
	"printed_at" timestamp with time zone NOT NULL,
	"by_membership_id" uuid,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receipt_rates_check" CHECK ("receipt_rates"."currency" = 'SOS' and "receipt_rates"."rate_milli" between 1 and 1000000000
        and "receipt_rates"."step" in (1, 10, 50, 100, 500, 1000, 5000) and "receipt_rates"."source" in ('browser', 'relay'))
);
--> statement-breakpoint
ALTER TABLE "currency_rates" ADD CONSTRAINT "currency_rates_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "currency_rates" ADD CONSTRAINT "currency_rates_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "currency_rates" ADD CONSTRAINT "currency_rates_by_fk" FOREIGN KEY ("by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_rates" ADD CONSTRAINT "receipt_rates_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_rates" ADD CONSTRAINT "receipt_rates_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_rates" ADD CONSTRAINT "receipt_rates_by_fk" FOREIGN KEY ("by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "currency_rates_seq_unique" ON "currency_rates" USING btree ("business_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "receipt_rates_order_unique" ON "receipt_rates" USING btree ("org_id","order_id");