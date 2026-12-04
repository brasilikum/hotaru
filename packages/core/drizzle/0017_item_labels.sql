ALTER TABLE `user_items` ADD `labeled_at` integer;--> statement-breakpoint
CREATE INDEX `user_items_labeled_idx` ON `user_items` (`user_id`,`labeled_at`) WHERE "user_items"."labeled_at" is not null;