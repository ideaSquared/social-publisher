CREATE TABLE `post_results` (
	`id` text PRIMARY KEY NOT NULL,
	`variant_id` text NOT NULL,
	`read_at` integer NOT NULL,
	`views` integer NOT NULL,
	`watched_percent` real,
	FOREIGN KEY (`variant_id`) REFERENCES `publication_variants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `post_results_variant_read_idx` ON `post_results` (`variant_id`,`read_at`);