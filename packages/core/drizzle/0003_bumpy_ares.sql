ALTER TABLE `items` ADD `undated` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `user_items_arrived_idx` ON `user_items` (`user_id`,`created_at`);