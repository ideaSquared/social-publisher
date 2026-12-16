ALTER TABLE `publication_variants` ADD `inbox_sent_at` integer;--> statement-breakpoint
ALTER TABLE `publication_variants` ADD `inbox_postiz_post_id` text;--> statement-breakpoint
ALTER TABLE `social_accounts` ADD `postiz_integration_id` text;--> statement-breakpoint
ALTER TABLE `social_accounts` ADD `postiz_channel_name` text;--> statement-breakpoint
CREATE UNIQUE INDEX `social_accounts_postiz_integration_id_unique` ON `social_accounts` (`postiz_integration_id`);