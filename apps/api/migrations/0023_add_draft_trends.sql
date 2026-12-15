ALTER TABLE `drafts` ADD `kind` text DEFAULT 'standard' NOT NULL;--> statement-breakpoint
ALTER TABLE `drafts` ADD `trend_sound` text;--> statement-breakpoint
ALTER TABLE `drafts` ADD `trend_use_by` text;