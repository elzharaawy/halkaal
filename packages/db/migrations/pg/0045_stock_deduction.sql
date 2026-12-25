CREATE TABLE "stock_deduction_issues" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"order_number" integer NOT NULL,
	"kind" text NOT NULL,
	"menu_item_id" uuid,
	"stock_item_id" uuid,
	"name" text NOT NULL,
	"quantity" integer DEFAULT 0 NOT NULL,
	"net_minor" bigint DEFAULT 0 NOT NULL,
	"message" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_deduction_issues_kind_check" CHECK ("stock_deduction_issues"."kind" in ('no_recipe', 'item_archived', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "stock_deduction_issues" ADD CONSTRAINT "stock_deduction_issues_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_deduction_issues" ADD CONSTRAINT "stock_deduction_issues_business_fk" FOREIGN KEY ("business_id","org_id") REFERENCES "public"."businesses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_deduction_issues" ADD CONSTRAINT "stock_deduction_issues_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_deduction_issues" ADD CONSTRAINT "stock_deduction_issues_order_fk" FOREIGN KEY ("order_id","org_id") REFERENCES "public"."orders"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_deduction_issues_location_idx" ON "stock_deduction_issues" USING btree ("location_id","occurred_at");--> statement-breakpoint
CREATE INDEX "stock_deduction_issues_order_idx" ON "stock_deduction_issues" USING btree ("order_id");