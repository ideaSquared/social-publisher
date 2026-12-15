CREATE TABLE `youtube_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`social_account_id` text NOT NULL,
	`created_by` text,
	`channel_id` text NOT NULL,
	`channel_title` text,
	`channel_handle` text,
	`scopes` text NOT NULL,
	`access_token_ciphertext` text NOT NULL,
	`refresh_token_ciphertext` text NOT NULL,
	`access_expires_at` integer NOT NULL,
	`status` text DEFAULT 'connected' NOT NULL,
	`status_message` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`social_account_id`) REFERENCES `social_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `youtube_connections_social_account_unique` ON `youtube_connections` (`social_account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `youtube_connections_channel_id_unique` ON `youtube_connections` (`channel_id`);--> statement-breakpoint
CREATE TABLE `youtube_oauth_states` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`social_account_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`social_account_id`) REFERENCES `social_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `youtube_oauth_states_expires_at_idx` ON `youtube_oauth_states` (`expires_at`);--> statement-breakpoint
ALTER TABLE `publication_variants` ADD `youtube_settings` text;--> statement-breakpoint
ALTER TABLE `publication_variants` ADD `publish_note` text;--> statement-breakpoint
ALTER TABLE `social_accounts` ADD `youtube_connection_id` text;