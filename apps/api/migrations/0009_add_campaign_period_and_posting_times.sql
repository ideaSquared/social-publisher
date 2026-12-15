ALTER TABLE `campaigns` ADD `start_date` text;--> statement-breakpoint
ALTER TABLE `campaigns` ADD `end_date` text;--> statement-breakpoint
ALTER TABLE `campaigns` ADD `pacing` text DEFAULT 'even' NOT NULL;--> statement-breakpoint
ALTER TABLE `schedule_settings` ADD `posting_times` text;