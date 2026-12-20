UPDATE `posts` SET `check_notes` = trim(`check_notes` || char(10) || 'Was a trend.' || CASE WHEN `trend_sound` IS NULL THEN '' ELSE ' Sound: ' || `trend_sound` END || CASE WHEN `trend_use_by` IS NULL THEN '' ELSE ' Use by: ' || `trend_use_by` END, char(10)) WHERE `kind` = 'trend';--> statement-breakpoint
UPDATE `drafts` SET `state` = 'rejected', `rejected_note` = 'Trends were removed from the app, so this is no longer built.', `claim_token_hash` = NULL, `claimed_at` = NULL, `lease_expires_at` = NULL, `claimed_by` = NULL WHERE (`kind` = 'trend' OR `build_on` = 'local') AND `state` IN ('queued', 'building', 'failed');--> statement-breakpoint
ALTER TABLE `drafts` DROP COLUMN `kind`;--> statement-breakpoint
ALTER TABLE `drafts` DROP COLUMN `trend_sound`;--> statement-breakpoint
ALTER TABLE `drafts` DROP COLUMN `trend_use_by`;--> statement-breakpoint
ALTER TABLE `drafts` DROP COLUMN `build_on`;--> statement-breakpoint
ALTER TABLE `posts` DROP COLUMN `kind`;--> statement-breakpoint
ALTER TABLE `posts` DROP COLUMN `trend_sound`;--> statement-breakpoint
ALTER TABLE `posts` DROP COLUMN `trend_use_by`;--> statement-breakpoint
ALTER TABLE `publication_variants` DROP COLUMN `inbox_sent_at`;--> statement-breakpoint
ALTER TABLE `publication_variants` DROP COLUMN `inbox_postiz_post_id`;