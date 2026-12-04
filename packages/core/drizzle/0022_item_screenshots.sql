ALTER TABLE `items` ADD `screenshot_at` integer;--> statement-breakpoint
ALTER TABLE `items` ADD `screenshot_attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `items` ADD `screenshot_failed_at` integer;