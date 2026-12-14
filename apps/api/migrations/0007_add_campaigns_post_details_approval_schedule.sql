CREATE TABLE `campaigns` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`brand_id` text NOT NULL,
	`name` text NOT NULL,
	`stage` text,
	`type` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'planned' NOT NULL,
	`goal` text DEFAULT '' NOT NULL,
	`audience` text DEFAULT '' NOT NULL,
	`call_to_action` text DEFAULT '' NOT NULL,
	`watch_for` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`brand_id`) REFERENCES `brands`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `campaigns_brand_name_nocase_unique` ON `campaigns` (`brand_id`,lower("name"));--> statement-breakpoint
CREATE INDEX `campaigns_workspace_id_idx` ON `campaigns` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `schedule_settings` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`week1_start` text NOT NULL,
	`break_start` text,
	`break_weeks` integer DEFAULT 0 NOT NULL,
	`slots` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `posts` ADD `organisation_id` text REFERENCES organisations(id);--> statement-breakpoint
ALTER TABLE `posts` ADD `campaign_id` text REFERENCES campaigns(id);--> statement-breakpoint
ALTER TABLE `posts` ADD `post_code` text;--> statement-breakpoint
ALTER TABLE `posts` ADD `pillar` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `posts` ADD `format` text;--> statement-breakpoint
ALTER TABLE `posts` ADD `check_notes` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `posts` ADD `link` text;--> statement-breakpoint
ALTER TABLE `posts` ADD `planned_week` integer;--> statement-breakpoint
ALTER TABLE `posts` ADD `planned_weekday` integer;--> statement-breakpoint
ALTER TABLE `posts` ADD `planned_date` text;--> statement-breakpoint
ALTER TABLE `posts` ADD `approval_state` text DEFAULT 'not_needed' NOT NULL;--> statement-breakpoint
ALTER TABLE `posts` ADD `approval_decided_by` text REFERENCES users(id);--> statement-breakpoint
ALTER TABLE `posts` ADD `approval_decided_at` integer;--> statement-breakpoint
ALTER TABLE `posts` ADD `approval_note` text;--> statement-breakpoint
CREATE INDEX `posts_campaign_id_idx` ON `posts` (`campaign_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `posts_org_post_code_nocase_unique` ON `posts` (`organisation_id`,lower("post_code"));--> statement-breakpoint
ALTER TABLE `publication_variants` ADD `planned_at` integer;--> statement-breakpoint
ALTER TABLE `publication_variants` ADD `planned_at_source` text;--> statement-breakpoint
UPDATE `posts` SET `organisation_id` = (SELECT `organisation_id` FROM `workspaces` WHERE `workspaces`.`id` = `posts`.`workspace_id`);
