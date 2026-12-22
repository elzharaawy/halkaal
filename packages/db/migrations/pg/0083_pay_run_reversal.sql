ALTER TABLE "pay_runs" DROP CONSTRAINT "pay_runs_period_unique";--> statement-breakpoint
ALTER TABLE "pay_runs" DROP CONSTRAINT "pay_runs_status_check";--> statement-breakpoint
ALTER TABLE "pay_runs" ADD COLUMN "reversed_by_name" text;--> statement-breakpoint
ALTER TABLE "pay_runs" ADD COLUMN "reversed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pay_runs" ADD COLUMN "reversal_reason" text;--> statement-breakpoint
ALTER TABLE "pay_runs" ADD COLUMN "reversal_date" date;--> statement-breakpoint
CREATE UNIQUE INDEX "pay_runs_period_live_unique" ON "pay_runs" USING btree ("pay_period_id") WHERE "pay_runs"."status" <> 'reversed';--> statement-breakpoint
ALTER TABLE "pay_runs" ADD CONSTRAINT "pay_runs_reversal_check" CHECK (("pay_runs"."status" = 'reversed') = ("pay_runs"."reversed_at" IS NOT NULL AND "pay_runs"."reversal_reason" IS NOT NULL AND "pay_runs"."reversal_date" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "pay_runs" ADD CONSTRAINT "pay_runs_status_check" CHECK ("pay_runs"."status" in ('exported', 'imported', 'posted', 'reversed'));