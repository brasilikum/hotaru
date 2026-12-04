CREATE TABLE `story_follows` (
	`user_id` text NOT NULL,
	`story_id` text NOT NULL,
	`followed_at` integer NOT NULL,
	`seen_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `story_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`story_id`) REFERENCES `stories`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `story_follows_user_followed_idx` ON `story_follows` (`user_id`,`followed_at`);--> statement-breakpoint
ALTER TABLE `items` ADD `story_joined_at` integer;--> statement-breakpoint
-- Items already in a story joined it about when they arrived (SI-553).
UPDATE `items` SET `story_joined_at` = `created_at` WHERE `story_id` IS NOT NULL;