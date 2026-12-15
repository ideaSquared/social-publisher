CREATE TABLE `post_media` (
	`post_id` text NOT NULL,
	`media_asset_id` text NOT NULL,
	`position` integer NOT NULL,
	PRIMARY KEY(`post_id`, `position`),
	FOREIGN KEY (`post_id`) REFERENCES `posts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`media_asset_id`) REFERENCES `media_assets`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `post_media_media_asset_id_idx` ON `post_media` (`media_asset_id`);--> statement-breakpoint
-- Every existing post's single image becomes its first image.
INSERT INTO `post_media` (`post_id`, `media_asset_id`, `position`) SELECT `id`, `media_asset_id`, 0 FROM `posts` WHERE `media_asset_id` IS NOT NULL;--> statement-breakpoint
-- `posts.media_asset_id` is no longer used. SQLite cannot drop a column that has a foreign key
-- without rebuilding the table, and dropping `posts` would cascade into its variants, so the
-- column is left in place, emptied, and ignored. Emptying it also stops it holding an image
-- back from clean-up.
UPDATE `posts` SET `media_asset_id` = NULL;
