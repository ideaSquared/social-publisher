ALTER TABLE `workspaces` ADD `colour` text;--> statement-breakpoint
UPDATE `workspaces` SET `colour` = '#e8911a' WHERE `name` = 'ideaSquared' AND `colour` IS NULL AND `is_internal` = 0;--> statement-breakpoint
UPDATE `workspaces` SET `colour` = '#dc1a45' WHERE `name` = 'AdoptDontShop' AND `colour` IS NULL AND `is_internal` = 0;--> statement-breakpoint
UPDATE `workspaces` SET `colour` = '#7c3aed' WHERE `name` = 'CreatrGrid' AND `colour` IS NULL AND `is_internal` = 0;--> statement-breakpoint
UPDATE `workspaces` SET `colour` = '#2f7d32' WHERE `name` = 'Wellyboot Games' AND `colour` IS NULL AND `is_internal` = 0;
