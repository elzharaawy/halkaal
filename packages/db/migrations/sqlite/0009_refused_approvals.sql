CREATE TABLE `refused_approvals` (
	`id` text PRIMARY KEY NOT NULL,
	`status_code` integer NOT NULL,
	`code` text NOT NULL,
	`message` text NOT NULL,
	`data` text NOT NULL,
	`refused_at` integer NOT NULL,
	`seen_at` integer,
	`seen_by_name` text
);
