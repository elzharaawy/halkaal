CREATE TABLE `hq_customers` (
	`id` integer PRIMARY KEY NOT NULL,
	`version` text NOT NULL,
	`last_seq` integer NOT NULL,
	`data` text NOT NULL,
	`checked_at` integer NOT NULL
);
