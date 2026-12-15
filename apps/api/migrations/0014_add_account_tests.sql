CREATE TABLE `account_tests` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`social_account_id` text NOT NULL,
	`started_by` text,
	`batch_id` text,
	`caption` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`steps` text NOT NULL,
	`post_state` text DEFAULT 'not_posted' NOT NULL,
	`failure` text,
	`message` text,
	`hidden_post_id` text,
	`hidden_variant_id` text,
	`hidden_media_asset_id` text,
	`external_post_id` text,
	`external_url` text,
	`provider_checkpoint` text,
	`resolved_at` integer,
	`resolved_by` text,
	`started_at` integer,
	`finished_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`social_account_id`) REFERENCES `social_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`started_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`resolved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `account_tests_account_idx` ON `account_tests` (`social_account_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `account_tests_status_idx` ON `account_tests` (`status`);--> statement-breakpoint
CREATE INDEX `account_tests_workspace_idx` ON `account_tests` (`workspace_id`);--> statement-breakpoint
ALTER TABLE `meta_connections` ADD `instagram_delete_state` text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE `meta_connections` ADD `instagram_delete_checked_at` integer;--> statement-breakpoint
ALTER TABLE `workspaces` ADD `is_internal` integer DEFAULT false NOT NULL;