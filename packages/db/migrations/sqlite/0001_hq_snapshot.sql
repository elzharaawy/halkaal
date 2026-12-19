CREATE TABLE `hq_snapshot` (
	`id` integer PRIMARY KEY NOT NULL,
	`version` text NOT NULL,
	`data` text NOT NULL,
	`received_at` integer NOT NULL
);
