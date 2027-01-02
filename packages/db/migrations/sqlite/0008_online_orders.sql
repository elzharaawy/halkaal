CREATE TABLE `live_online_orders` (
	`id` text PRIMARY KEY NOT NULL,
	`order_id` text NOT NULL,
	`status` text NOT NULL,
	`claimed_by_membership_id` text NOT NULL,
	`claimed_by_name` text NOT NULL,
	`claimed_by_device_id` text NOT NULL,
	`guest_name` text,
	`pickup_at` integer,
	`data` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `live_online_orders_order_idx` ON `live_online_orders` (`order_id`);--> statement-breakpoint
CREATE INDEX `live_online_orders_status_idx` ON `live_online_orders` (`status`);