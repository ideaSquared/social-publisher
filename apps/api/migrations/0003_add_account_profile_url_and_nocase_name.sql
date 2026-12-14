ALTER TABLE `social_accounts` ADD `profile_url` text;--> statement-breakpoint
CREATE UNIQUE INDEX `social_accounts_platform_handle_nocase_unique` ON `social_accounts` (`platform`,lower("handle"));