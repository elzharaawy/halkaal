CREATE TABLE `live_holds` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`location_id` text NOT NULL,
	`why` text NOT NULL,
	`data` text,
	`opened_at` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `live_holds_why_idx` ON `live_holds` (`why`,`opened_at`);--> statement-breakpoint
CREATE INDEX `live_tickets_order_idx` ON `live_tickets` (`order_id`);