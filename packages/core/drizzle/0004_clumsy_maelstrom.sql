CREATE TABLE `feed_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`prefix` text NOT NULL,
	`hash` text NOT NULL,
	`last_used_at` integer,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `feed_tokens_hash_unique` ON `feed_tokens` (`hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `feed_tokens_user_kind_idx` ON `feed_tokens` (`user_id`,`kind`);--> statement-breakpoint
DROP INDEX `user_items_starred_idx`;--> statement-breakpoint
CREATE INDEX `user_items_starred_idx` ON `user_items` (`user_id`,`starred_at`,`item_id`);