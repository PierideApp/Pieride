-- Calendriers iCal (issue #58) : nom, couleur et masquage sur `services`, journée entière et
-- description sur `courses`. La table `calendars` prévue par le schéma d'architecture est
-- remplacée par ces colonnes : un calendrier iCal est un service lié comme les autres, et ses
-- événements sont des lignes de `courses`.
ALTER TABLE `services` ADD `name` text;--> statement-breakpoint
ALTER TABLE `services` ADD `color` text;--> statement-breakpoint
ALTER TABLE `services` ADD `hidden` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `courses` ADD `all_day` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `courses` ADD `description` text;
