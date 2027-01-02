ALTER TABLE "online_orders" DROP CONSTRAINT "online_orders_status_check";--> statement-breakpoint
ALTER TABLE "online_orders" DROP CONSTRAINT "online_orders_shape";--> statement-breakpoint
ALTER TABLE "stock_waste" DROP CONSTRAINT "stock_waste_reason_check";--> statement-breakpoint
ALTER TABLE "online_orders" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "online_orders" ADD COLUMN "closed_by_name" text;--> statement-breakpoint
ALTER TABLE "online_orders" ADD COLUMN "closed_approved_by_name" text;--> statement-breakpoint
ALTER TABLE "online_orders" ADD COLUMN "closed_reason" text;--> statement-breakpoint
ALTER TABLE "online_orders" ADD CONSTRAINT "online_orders_status_check" CHECK ("online_orders"."status" in ('pending', 'accepted', 'rejected', 'expired', 'not_collected'));--> statement-breakpoint
ALTER TABLE "online_orders" ADD CONSTRAINT "online_orders_shape" CHECK (("online_orders"."status" in ('accepted', 'not_collected')) = ("online_orders"."order_id" is not null)
        and ("online_orders"."status" = 'rejected') = ("online_orders"."reject_reason" is not null)
        and ("online_orders"."status" = 'pending') = ("online_orders"."decided_at" is null)
        and ("online_orders"."status" = 'not_collected') = ("online_orders"."closed_at" is not null)
        and ("online_orders"."closed_at" is null) = ("online_orders"."closed_reason" is null));--> statement-breakpoint
ALTER TABLE "stock_waste" ADD CONSTRAINT "stock_waste_reason_check" CHECK ("stock_waste"."reason" in ('spoiled', 'dropped', 'overproduced', 'staff_meal', 'other', 'not_collected'));