CREATE TABLE "refund_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"order_line_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"net_minor" bigint NOT NULL,
	"tax_minor" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refund_lines_quantity_positive" CHECK ("refund_lines"."quantity" > 0),
	CONSTRAINT "refund_lines_amounts" CHECK ("refund_lines"."net_minor" >= 0 and "refund_lines"."tax_minor" >= 0)
);
--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_cash_change";--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "voided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "voided_by_name" text;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "void_approved_by_name" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "kind" text DEFAULT 'payment' NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "approved_by_name" text;--> statement-breakpoint
ALTER TABLE "refund_lines" ADD CONSTRAINT "refund_lines_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_lines" ADD CONSTRAINT "refund_lines_payment_fk" FOREIGN KEY ("payment_id","org_id") REFERENCES "public"."payments"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_lines" ADD CONSTRAINT "refund_lines_order_line_fk" FOREIGN KEY ("order_line_id","org_id") REFERENCES "public"."order_lines"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "refund_lines_order_line_idx" ON "refund_lines" USING btree ("order_line_id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_kind_check" CHECK ("payments"."kind" in ('payment', 'refund'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_refund_reason" CHECK ("payments"."kind" = 'payment' or "payments"."reason" is not null);--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_cash_change" CHECK (("payments"."kind" = 'refund' and "payments"."tendered_minor" is null and "payments"."change_minor" = 0) or ("payments"."kind" = 'payment' and "payments"."method" = 'cash' and "payments"."tendered_minor" is not null and "payments"."tendered_minor" = "payments"."amount_minor" + "payments"."tip_minor" + "payments"."change_minor" and "payments"."change_minor" >= 0) or ("payments"."kind" = 'payment' and "payments"."method" = 'card' and "payments"."tendered_minor" is null and "payments"."change_minor" = 0));