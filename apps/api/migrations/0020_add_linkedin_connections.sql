CREATE TABLE `linkedin_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`organisation_id` text NOT NULL,
	`created_by` text,
	`scopes` text NOT NULL,
	`access_token_ciphertext` text NOT NULL,
	`access_expires_at` integer NOT NULL,
	`refresh_token_ciphertext` text,
	`refresh_expires_at` integer,
	`status` text DEFAULT 'connected' NOT NULL,
	`status_message` text,
	`pages_checked_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organisation_id`) REFERENCES `organisations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `linkedin_connections_organisation_unique` ON `linkedin_connections` (`organisation_id`);--> statement-breakpoint
CREATE TABLE `linkedin_oauth_states` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`organisation_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organisation_id`) REFERENCES `organisations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `linkedin_oauth_states_expires_at_idx` ON `linkedin_oauth_states` (`expires_at`);--> statement-breakpoint
CREATE TABLE `linkedin_pages` (
	`id` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`organization_id` text NOT NULL,
	`name` text NOT NULL,
	`vanity_name` text,
	`kind` text NOT NULL,
	`role` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`unavailable_since` integer,
	FOREIGN KEY (`connection_id`) REFERENCES `linkedin_connections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `linkedin_pages_connection_organization_unique` ON `linkedin_pages` (`connection_id`,`organization_id`);--> statement-breakpoint
ALTER TABLE `social_accounts` ADD `linkedin_connection_id` text;