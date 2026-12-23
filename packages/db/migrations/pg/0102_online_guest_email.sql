CREATE TABLE "online_order_mails" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"online_order_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'sending' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "online_order_mails_kind_check" CHECK ("online_order_mails"."kind" in ('accepted', 'ready')),
	CONSTRAINT "online_order_mails_status_check" CHECK ("online_order_mails"."status" in ('sending', 'sent', 'failed') and ("online_order_mails"."status" = 'sending') = ("online_order_mails"."finished_at" is null))
);
--> statement-breakpoint
ALTER TABLE "online_orders" DROP CONSTRAINT "online_orders_anonymised_check";--> statement-breakpoint
ALTER TABLE "online_orders" ADD COLUMN "guest_email" text;--> statement-breakpoint
ALTER TABLE "online_order_mails" ADD CONSTRAINT "online_order_mails_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "online_order_mails" ADD CONSTRAINT "online_order_mails_online_order_fk" FOREIGN KEY ("online_order_id","org_id") REFERENCES "public"."online_orders"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "online_order_mails_unique" ON "online_order_mails" USING btree ("online_order_id","kind");--> statement-breakpoint
ALTER TABLE "online_orders" ADD CONSTRAINT "online_orders_email_check" CHECK (length("online_orders"."guest_email") <= 254);--> statement-breakpoint
ALTER TABLE "online_orders" ADD CONSTRAINT "online_orders_anonymised_check" CHECK ("online_orders"."anonymised_at" is null or ("online_orders"."guest_name" = 'Guest' and "online_orders"."guest_phone" = '' and "online_orders"."note" is null
        and "online_orders"."guest_email" is null and "online_orders"."status" <> 'pending'));