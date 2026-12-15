CREATE TABLE `campaign_suggestions` (
	`id` text PRIMARY KEY NOT NULL,
	`organisation_id` text NOT NULL,
	`key` text NOT NULL,
	`workspace_id` text NOT NULL,
	`brand_id` text NOT NULL,
	`name` text NOT NULL,
	`goal` text DEFAULT '' NOT NULL,
	`audience` text DEFAULT '' NOT NULL,
	`call_to_action` text DEFAULT '' NOT NULL,
	`start_date` text,
	`end_date` text,
	`reason` text NOT NULL,
	`sources` text DEFAULT '[]' NOT NULL,
	`state` text DEFAULT 'suggested' NOT NULL,
	`campaign_id` text,
	`content_hash` text NOT NULL,
	`created_by_key_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organisation_id`) REFERENCES `organisations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`brand_id`) REFERENCES `brands`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by_key_id`) REFERENCES `import_keys`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `campaign_suggestions_org_key_nocase_unique` ON `campaign_suggestions` (`organisation_id`,lower("key"));--> statement-breakpoint
CREATE UNIQUE INDEX `campaign_suggestions_brand_name_nocase_unique` ON `campaign_suggestions` (`brand_id`,lower("name"));--> statement-breakpoint
CREATE INDEX `campaign_suggestions_workspace_state_idx` ON `campaign_suggestions` (`workspace_id`,`state`);--> statement-breakpoint
CREATE INDEX `campaign_suggestions_created_by_key_idx` ON `campaign_suggestions` (`created_by_key_id`,`created_at`);