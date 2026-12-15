CREATE TABLE `import_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`organisation_id` text NOT NULL,
	`name` text NOT NULL,
	`key_prefix` text NOT NULL,
	`key_hash` text NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer,
	FOREIGN KEY (`organisation_id`) REFERENCES `organisations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `import_keys_key_hash_unique` ON `import_keys` (`key_hash`);--> statement-breakpoint
CREATE INDEX `import_keys_organisation_id_idx` ON `import_keys` (`organisation_id`);--> statement-breakpoint
ALTER TABLE `media_assets` ADD `sha256` text;--> statement-breakpoint
CREATE INDEX `media_assets_workspace_sha256_idx` ON `media_assets` (`workspace_id`,`sha256`);--> statement-breakpoint
ALTER TABLE `posts` ADD `source` text DEFAULT 'composer' NOT NULL;--> statement-breakpoint
ALTER TABLE `posts` ADD `import_ref` text;--> statement-breakpoint
ALTER TABLE `posts` ADD `content_hash` text;--> statement-breakpoint
ALTER TABLE `posts` ADD `last_imported_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `posts_org_import_ref_nocase_unique` ON `posts` (`organisation_id`,lower("import_ref"));