CREATE TABLE `live_time_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`membership_id` text NOT NULL,
	`status` text NOT NULL,
	`trading_day` text NOT NULL,
	`data` text NOT NULL,
	`clocked_in_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `live_time_entries_one_open` ON `live_time_entries` (`membership_id`) WHERE status = 'open';--> statement-breakpoint
CREATE INDEX `live_time_entries_day_idx` ON `live_time_entries` (`membership_id`,`trading_day`);