-- Makes the Meta login organisation-wide.
--
-- meta_connections and meta_oauth_states are rebuilt (they were tied to a workspace), and a table
-- of the Instagram accounts a login returned is added. Rows that exist are converted, not lost:
--   * each connection keeps its ID, so its encrypted token (bound to that ID) still decrypts;
--   * a connection takes the organisation of its workspace;
--   * if an organisation has more than one connection, the newest is kept and the accounts that
--     used the older ones are moved onto it (one Meta login per organisation);
--   * the accounts a login offered (`discovered`) and the accounts already linked become rows of
--     meta_instagram_accounts, and every account link on social_accounts is restored.
-- Pending logins (meta_oauth_states) last 10 minutes, so they are not carried over.

CREATE TABLE `__meta_old` AS
  SELECT c.`id` AS `id`, w.`organisation_id` AS `organisation_id`, c.`created_by` AS `created_by`,
         c.`token_ciphertext` AS `token_ciphertext`, c.`expires_at` AS `expires_at`,
         c.`discovered` AS `discovered`, c.`created_at` AS `created_at`
  FROM `meta_connections` c
  INNER JOIN `workspaces` w ON w.`id` = c.`workspace_id`;--> statement-breakpoint
CREATE TABLE `__meta_map` AS
  SELECT o.`id` AS `old_id`,
         (SELECT p.`id` FROM `__meta_old` p WHERE p.`organisation_id` = o.`organisation_id`
          ORDER BY p.`created_at` DESC, p.`id` DESC LIMIT 1) AS `primary_id`
  FROM `__meta_old` o;--> statement-breakpoint
CREATE TABLE `__meta_links` AS
  SELECT `id` AS `account_id`, `meta_connection_id` AS `connection_id`, `instagram_user_id` AS `instagram_user_id`, `handle` AS `handle`
  FROM `social_accounts` WHERE `meta_connection_id` IS NOT NULL;--> statement-breakpoint
-- Detach the accounts, so dropping the old table cannot touch them.
UPDATE `social_accounts` SET `meta_connection_id` = NULL WHERE `meta_connection_id` IS NOT NULL;--> statement-breakpoint
DROP TABLE `meta_connections`;--> statement-breakpoint
DROP TABLE `meta_oauth_states`;--> statement-breakpoint
CREATE TABLE `meta_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`organisation_id` text NOT NULL,
	`created_by` text,
	`token_ciphertext` text,
	`expires_at` integer,
	`status` text DEFAULT 'connected' NOT NULL,
	`refreshed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organisation_id`) REFERENCES `organisations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);--> statement-breakpoint
CREATE INDEX `meta_connections_organisation_id_idx` ON `meta_connections` (`organisation_id`);--> statement-breakpoint
CREATE TABLE `meta_oauth_states` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`organisation_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organisation_id`) REFERENCES `organisations`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE INDEX `meta_oauth_states_expires_at_idx` ON `meta_oauth_states` (`expires_at`);--> statement-breakpoint
CREATE TABLE `meta_instagram_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`instagram_user_id` text NOT NULL,
	`username` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`unavailable_since` integer,
	FOREIGN KEY (`connection_id`) REFERENCES `meta_connections`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE UNIQUE INDEX `meta_instagram_accounts_connection_user_unique` ON `meta_instagram_accounts` (`connection_id`,`instagram_user_id`);--> statement-breakpoint
-- Convert the connections that were kept (the newest of each organisation).
INSERT INTO `meta_connections` (`id`, `organisation_id`, `created_by`, `token_ciphertext`, `expires_at`, `status`, `refreshed_at`, `created_at`, `updated_at`)
  SELECT o.`id`, o.`organisation_id`, o.`created_by`, o.`token_ciphertext`, o.`expires_at`, 'connected', o.`created_at`, o.`created_at`, o.`created_at`
  FROM `__meta_old` o
  WHERE o.`id` IN (SELECT `primary_id` FROM `__meta_map`);--> statement-breakpoint
-- The accounts each login offered and had not yet been chosen from.
INSERT OR IGNORE INTO `meta_instagram_accounts` (`id`, `connection_id`, `instagram_user_id`, `username`, `created_at`, `last_seen_at`)
  SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))),
         m.`primary_id`, json_extract(j.`value`, '$.instagramUserId'), lower(json_extract(j.`value`, '$.username')), o.`created_at`, o.`created_at`
  FROM `__meta_old` o
  INNER JOIN `__meta_map` m ON m.`old_id` = o.`id`
  INNER JOIN json_each(o.`discovered`) j
  WHERE json_extract(j.`value`, '$.instagramUserId') IS NOT NULL AND json_extract(j.`value`, '$.username') IS NOT NULL;--> statement-breakpoint
-- The accounts that were already linked to a workspace account.
INSERT OR IGNORE INTO `meta_instagram_accounts` (`id`, `connection_id`, `instagram_user_id`, `username`, `created_at`, `last_seen_at`)
  SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))),
         m.`primary_id`, l.`instagram_user_id`, l.`handle`, o.`created_at`, o.`created_at`
  FROM `__meta_links` l
  INNER JOIN `__meta_map` m ON m.`old_id` = l.`connection_id`
  INNER JOIN `__meta_old` o ON o.`id` = l.`connection_id`
  WHERE l.`instagram_user_id` IS NOT NULL;--> statement-breakpoint
-- Put every link back, on the kept connection.
UPDATE `social_accounts`
  SET `meta_connection_id` = (
    SELECT m.`primary_id` FROM `__meta_links` l
    INNER JOIN `__meta_map` m ON m.`old_id` = l.`connection_id`
    WHERE l.`account_id` = `social_accounts`.`id`)
  WHERE `id` IN (SELECT `account_id` FROM `__meta_links`);--> statement-breakpoint
DROP TABLE `__meta_links`;--> statement-breakpoint
DROP TABLE `__meta_map`;--> statement-breakpoint
DROP TABLE `__meta_old`;
