ALTER TABLE `user_items` ADD `vote_reason` text;--> statement-breakpoint
ALTER TABLE `user_items` ADD `voted_at` integer;--> statement-breakpoint
CREATE INDEX `user_items_voted_idx` ON `user_items` (`user_id`,`voted_at`) WHERE "user_items"."voted_at" is not null;