CREATE TABLE `live_order_moves` (
	`id` text PRIMARY KEY NOT NULL,
	`order_id` text NOT NULL,
	`to_order_id` text,
	`kind` text NOT NULL,
	`by_membership_id` text,
	`data` text NOT NULL,
	`happened_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `live_order_moves_order_idx` ON `live_order_moves` (`order_id`);--> statement-breakpoint
ALTER TABLE `live_tickets` ADD `split_from_id` text;