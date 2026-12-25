CREATE TABLE `live_cash_movements` (
	`id` text PRIMARY KEY NOT NULL,
	`shift_id` text NOT NULL,
	`kind` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`data` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `live_cash_movements_shift_idx` ON `live_cash_movements` (`shift_id`);--> statement-breakpoint
CREATE TABLE `live_payments` (
	`id` text PRIMARY KEY NOT NULL,
	`order_id` text NOT NULL,
	`shift_id` text,
	`kind` text NOT NULL,
	`method` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`tip_minor` integer NOT NULL,
	`data` text NOT NULL,
	`lines` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `live_payments_order_idx` ON `live_payments` (`order_id`);--> statement-breakpoint
CREATE INDEX `live_payments_shift_idx` ON `live_payments` (`shift_id`);--> statement-breakpoint
CREATE INDEX `live_payments_created_idx` ON `live_payments` (`created_at`);--> statement-breakpoint
CREATE TABLE `live_shifts` (
	`id` text PRIMARY KEY NOT NULL,
	`status` text NOT NULL,
	`data` text NOT NULL,
	`opened_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `live_shifts_open_idx` ON `live_shifts` (`status`) WHERE status = 'open';