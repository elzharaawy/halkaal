ALTER TABLE "online_orders" DROP CONSTRAINT "online_orders_shape";--> statement-breakpoint
ALTER TABLE "online_orders" ADD COLUMN "relay_order_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "online_orders_relay_order_unique" ON "online_orders" USING btree ("relay_order_id");--> statement-breakpoint
ALTER TABLE "online_orders" ADD CONSTRAINT "online_orders_shape" CHECK (("online_orders"."status" in ('accepted', 'not_collected')) = ("online_orders"."order_id" is not null or "online_orders"."relay_order_id" is not null)
        and ("online_orders"."order_id" is null or "online_orders"."relay_order_id" is null or "online_orders"."order_id" = "online_orders"."relay_order_id")
        and ("online_orders"."status" = 'rejected') = ("online_orders"."reject_reason" is not null)
        and ("online_orders"."status" = 'pending') = ("online_orders"."decided_at" is null)
        and ("online_orders"."status" = 'not_collected') = ("online_orders"."closed_at" is not null)
        and ("online_orders"."closed_at" is null) = ("online_orders"."closed_reason" is null));