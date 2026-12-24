CREATE TABLE "discounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"value" integer NOT NULL,
	"includes_alcohol" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discounts_business_name_unique" UNIQUE("business_id","name"),
	CONSTRAINT "discounts_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "discounts_value_check" CHECK ("discounts"."value" > 0 and ("discounts"."kind" = 'amount' or ("discounts"."kind" = 'percent' and "discounts"."value" < 1000000)))
);
--> statement-breakpoint
ALTER TABLE "order_audit_signoffs" DROP CONSTRAINT "order_audit_signoffs_kind_check";--> statement-breakpoint
ALTER TABLE "refund_lines" DROP CONSTRAINT "refund_lines_amounts";--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "discount_staff_ppm" integer DEFAULT 100000 NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "discount_staff_max_minor" bigint DEFAULT 1000 NOT NULL;--> statement-breakpoint
ALTER TABLE "menu_categories" ADD COLUMN "is_alcohol" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "alcohol" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "discount" jsonb;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "discount" jsonb;--> statement-breakpoint
ALTER TABLE "refund_lines" ADD COLUMN "discount_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "discounts" ADD CONSTRAINT "discounts_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discounts" ADD CONSTRAINT "discounts_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_discount_limit" CHECK ("businesses"."discount_staff_ppm" BETWEEN 0 AND 999999 AND "businesses"."discount_staff_max_minor" >= 0);--> statement-breakpoint
ALTER TABLE "order_audit_signoffs" ADD CONSTRAINT "order_audit_signoffs_kind_check" CHECK ("order_audit_signoffs"."kind" in ('void', 'refund', 'discount', 'sync', 'flag'));--> statement-breakpoint
ALTER TABLE "refund_lines" ADD CONSTRAINT "refund_lines_amounts" CHECK ("refund_lines"."net_minor" >= 0 and "refund_lines"."tax_minor" >= 0 and "refund_lines"."discount_minor" >= 0);