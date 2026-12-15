CREATE TABLE `tiktok_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`social_account_id` text NOT NULL,
	`created_by` text,
	`open_id` text NOT NULL,
	`nickname` text,
	`username` text,
	`scopes` text NOT NULL,
	`access_token_ciphertext` text NOT NULL,
	`refresh_token_ciphertext` text NOT NULL,
	`access_expires_at` integer NOT NULL,
	`refresh_expires_at` integer NOT NULL,
	`status` text DEFAULT 'connected' NOT NULL,
	`status_message` text,
	`creator_facts` text,
	`creator_checked_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`social_account_id`) REFERENCES `social_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tiktok_connections_social_account_unique` ON `tiktok_connections` (`social_account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `tiktok_connections_open_id_unique` ON `tiktok_connections` (`open_id`);--> statement-breakpoint
CREATE TABLE `tiktok_oauth_states` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`social_account_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`social_account_id`) REFERENCES `social_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `tiktok_oauth_states_expires_at_idx` ON `tiktok_oauth_states` (`expires_at`);--> statement-breakpoint
ALTER TABLE `publication_variants` ADD `tiktok_settings` text;--> statement-breakpoint
ALTER TABLE `social_accounts` ADD `tiktok_connection_id` text;