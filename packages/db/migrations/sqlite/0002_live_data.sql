CREATE TABLE `item_availability` (
	`item_id` text PRIMARY KEY NOT NULL,
	`is_available` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `live_orders` (
	`id` text PRIMARY KEY NOT NULL,
	`location_id` text NOT NULL,
	`status` text NOT NULL,
	`table_id` text,
	`trading_day` text NOT NULL,
	`order_number` integer NOT NULL,
	`version` integer NOT NULL,
	`data` text NOT NULL,
	`opened_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `live_orders_open_table_idx` ON `live_orders` (`table_id`) WHERE status = 'open' and table_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `live_orders_number_idx` ON `live_orders` (`location_id`,`trading_day`,`order_number`);--> statement-breakpoint
CREATE INDEX `live_orders_status_idx` ON `live_orders` (`status`);--> statement-breakpoint
CREATE TABLE `live_tickets` (
	`id` text PRIMARY KEY NOT NULL,
	`order_id` text NOT NULL,
	`location_id` text NOT NULL,
	`station_id` text,
	`status` text NOT NULL,
	`sent_at` integer NOT NULL,
	`done_at` integer
);
--> statement-breakpoint
CREATE INDEX `live_tickets_status_idx` ON `live_tickets` (`status`,`sent_at`);--> statement-breakpoint
CREATE TABLE `order_counters` (
	`location_id` text NOT NULL,
	`trading_day` text NOT NULL,
	`last_number` integer NOT NULL,
	PRIMARY KEY(`location_id`, `trading_day`)
);
--> statement-breakpoint
CREATE TABLE `pin_attempts` (
	`membership_id` text PRIMARY KEY NOT NULL,
	`failed` integer DEFAULT 0 NOT NULL,
	`locked_until` integer
);
--> statement-breakpoint
CREATE TABLE `tablet_codes` (
	`code_hash` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer
);
--> statement-breakpoint
CREATE TABLE `tablets` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`token_hash` text NOT NULL,
	`paired_at` integer NOT NULL,
	`last_seen_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tablets_token_hash_unique` ON `tablets` (`token_hash`);--> statement-breakpoint
ALTER TABLE `outbox` ADD `seq` integer;--> statement-breakpoint
ALTER TABLE `outbox` ADD `aggregate_id` text;--> statement-breakpoint
ALTER TABLE `outbox` ADD `occurred_at` integer;--> statement-breakpoint
ALTER TABLE `outbox` ADD `device_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `outbox_seq_idx` ON `outbox` (`seq`);