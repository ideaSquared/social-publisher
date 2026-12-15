CREATE TABLE `external_posts` (
	`id` text PRIMARY KEY NOT NULL,
	`organisation_id` text NOT NULL,
	`brand_id` text NOT NULL,
	`key` text NOT NULL,
	`title` text NOT NULL,
	`format` text NOT NULL,
	`platforms` text NOT NULL,
	`campaign_id` text,
	`pillar` text DEFAULT '' NOT NULL,
	`planned_date` text,
	`note` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organisation_id`) REFERENCES `organisations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`brand_id`) REFERENCES `brands`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `external_posts_org_key_nocase_unique` ON `external_posts` (`organisation_id`,lower("key"));--> statement-breakpoint
CREATE INDEX `external_posts_brand_id_idx` ON `external_posts` (`brand_id`);