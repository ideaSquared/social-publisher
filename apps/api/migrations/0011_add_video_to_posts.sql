CREATE TABLE `media_upload_parts` (
	`upload_id` text NOT NULL,
	`part_number` integer NOT NULL,
	`etag` text NOT NULL,
	`size` integer NOT NULL,
	PRIMARY KEY(`upload_id`, `part_number`),
	FOREIGN KEY (`upload_id`) REFERENCES `media_uploads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `media_uploads` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`uploaded_by` text,
	`filename` text NOT NULL,
	`mime_type` text NOT NULL,
	`file_size` integer NOT NULL,
	`sha256` text,
	`cover_media_asset_id` text,
	`storage_key` text NOT NULL,
	`r2_upload_id` text NOT NULL,
	`state` text DEFAULT 'uploading' NOT NULL,
	`media_asset_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`uploaded_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `media_uploads_storage_key_unique` ON `media_uploads` (`storage_key`);--> statement-breakpoint
CREATE INDEX `media_uploads_workspace_id_idx` ON `media_uploads` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `media_uploads_updated_at_idx` ON `media_uploads` (`updated_at`);--> statement-breakpoint
ALTER TABLE `media_assets` ADD `kind` text DEFAULT 'image' NOT NULL;--> statement-breakpoint
ALTER TABLE `media_assets` ADD `duration_ms` integer;--> statement-breakpoint
ALTER TABLE `media_assets` ADD `video_codec` text;--> statement-breakpoint
ALTER TABLE `media_assets` ADD `has_audio` integer;--> statement-breakpoint
ALTER TABLE `media_assets` ADD `audio_codec` text;--> statement-breakpoint
ALTER TABLE `media_assets` ADD `frame_rate` real;--> statement-breakpoint
ALTER TABLE `media_assets` ADD `fast_start` integer;--> statement-breakpoint
ALTER TABLE `media_assets` ADD `cover_media_asset_id` text REFERENCES media_assets(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `post_media` ADD `role` text DEFAULT 'image' NOT NULL;--> statement-breakpoint
ALTER TABLE `publication_variants` ADD `processing_started_at` integer;