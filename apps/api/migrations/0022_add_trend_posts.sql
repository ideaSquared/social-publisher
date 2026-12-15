ALTER TABLE `posts` ADD `kind` text DEFAULT 'standard' NOT NULL;--> statement-breakpoint
ALTER TABLE `posts` ADD `trend_sound` text;--> statement-breakpoint
ALTER TABLE `posts` ADD `trend_use_by` text;