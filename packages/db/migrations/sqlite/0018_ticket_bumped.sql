ALTER TABLE `live_tickets` ADD `bumped_at` integer;--> statement-breakpoint
-- Tickets finished before count as bumped, so none of them comes back on the kitchen screen.
UPDATE `live_tickets` SET `bumped_at` = coalesce(`done_at`, `sent_at`) WHERE `status` = 'done';
