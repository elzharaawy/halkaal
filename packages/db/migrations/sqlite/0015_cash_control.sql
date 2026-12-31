CREATE TABLE `hq_closes` (
	`id` text PRIMARY KEY NOT NULL,
	`shift_id` text NOT NULL,
	`status` text NOT NULL,
	`detail` text,
	`reported_at` integer,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `live_payment_checks` (
	`id` text PRIMARY KEY NOT NULL,
	`payment_id` text NOT NULL,
	`order_id` text NOT NULL,
	`outcome` text NOT NULL,
	`data` text NOT NULL,
	`checked_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `live_payment_checks_order_idx` ON `live_payment_checks` (`order_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `live_payment_checks_once` ON `live_payment_checks` (`payment_id`,`outcome`);