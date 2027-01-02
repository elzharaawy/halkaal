CREATE TABLE `live_table_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`claim_id` text NOT NULL,
	`covers` integer NOT NULL,
	`status` text NOT NULL,
	`order_id` text,
	`claimed_by_membership_id` text NOT NULL,
	`claimed_by_name` text NOT NULL,
	`claimed_by_device_id` text NOT NULL,
	`data` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `live_table_requests_claim_idx` ON `live_table_requests` (`claim_id`);--> statement-breakpoint
CREATE INDEX `live_table_requests_status_idx` ON `live_table_requests` (`status`);