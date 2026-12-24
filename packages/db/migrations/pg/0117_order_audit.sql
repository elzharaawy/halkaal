CREATE TABLE "order_audit_signoffs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"source_id" uuid NOT NULL,
	"signed_by_membership_id" uuid NOT NULL,
	"signed_by_name" text NOT NULL,
	"note" text,
	"own" boolean DEFAULT false NOT NULL,
	"signed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_audit_signoffs_once" UNIQUE("kind","source_id"),
	CONSTRAINT "order_audit_signoffs_kind_check" CHECK ("order_audit_signoffs"."kind" in ('void', 'refund', 'sync', 'flag'))
);
--> statement-breakpoint
ALTER TABLE "order_audit_signoffs" ADD CONSTRAINT "order_audit_signoffs_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_audit_signoffs" ADD CONSTRAINT "order_audit_signoffs_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_audit_signoffs" ADD CONSTRAINT "order_audit_signoffs_by_fk" FOREIGN KEY ("signed_by_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_audit_signoffs_location_idx" ON "order_audit_signoffs" USING btree ("location_id","signed_at");--> statement-breakpoint
CREATE INDEX "order_lines_voided_idx" ON "order_lines" USING btree ("voided_at") WHERE "order_lines"."status" = 'void';