CREATE TABLE `stories` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
);
--> statement-breakpoint
ALTER TABLE `items` ADD `story_id` text REFERENCES stories(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `items` ADD `story_match` text;--> statement-breakpoint
ALTER TABLE `items` ADD `story_same` real;--> statement-breakpoint
CREATE INDEX `items_story_idx` ON `items` (`story_id`,`published_at`) WHERE "items"."story_id" is not null;--> statement-breakpoint
ALTER TABLE `user_items` ADD `story_split` integer DEFAULT false NOT NULL;