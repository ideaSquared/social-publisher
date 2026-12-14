ALTER TABLE `social_accounts` RENAME COLUMN "instagram_user_id" TO "platform_account_id";--> statement-breakpoint
CREATE TABLE `meta_facebook_pages` (
	`id` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`page_id` text NOT NULL,
	`name` text NOT NULL,
	`link` text,
	`username` text,
	`created_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`unavailable_since` integer,
	FOREIGN KEY (`connection_id`) REFERENCES `meta_connections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `meta_facebook_pages_connection_page_unique` ON `meta_facebook_pages` (`connection_id`,`page_id`);--> statement-breakpoint
DROP INDEX `social_accounts_instagram_user_id_unique`;--> statement-breakpoint
CREATE UNIQUE INDEX `social_accounts_platform_account_id_unique` ON `social_accounts` (`platform`,`platform_account_id`);--> statement-breakpoint
ALTER TABLE `meta_connections` ADD `facebook_pages_state` text DEFAULT 'not_checked' NOT NULL;--> statement-breakpoint
ALTER TABLE `meta_connections` ADD `facebook_pages_message` text;--> statement-breakpoint
ALTER TABLE `meta_connections` ADD `facebook_pages_checked_at` integer;