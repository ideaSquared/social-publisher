CREATE TABLE `meta_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`created_by` text,
	`token_ciphertext` text NOT NULL,
	`expires_at` integer,
	`discovered` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `meta_connections_workspace_id_idx` ON `meta_connections` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `meta_oauth_states` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `meta_oauth_states_expires_at_idx` ON `meta_oauth_states` (`expires_at`);--> statement-breakpoint
ALTER TABLE `publication_variants` ADD `external_url` text;--> statement-breakpoint
ALTER TABLE `social_accounts` ADD `instagram_user_id` text;--> statement-breakpoint
ALTER TABLE `social_accounts` ADD `meta_connection_id` text REFERENCES meta_connections(id);--> statement-breakpoint
CREATE UNIQUE INDEX `social_accounts_instagram_user_id_unique` ON `social_accounts` (`instagram_user_id`);