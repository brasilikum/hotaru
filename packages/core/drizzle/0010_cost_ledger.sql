CREATE TABLE `ai_calls` (
	`call_id` text NOT NULL,
	`user_id` text NOT NULL,
	`stage` text NOT NULL,
	`item_id` text,
	`kind` text NOT NULL,
	`model` text NOT NULL,
	`tokens_in` integer DEFAULT 0 NOT NULL,
	`tokens_out` integer DEFAULT 0 NOT NULL,
	`cost_usd` real DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	PRIMARY KEY(`call_id`, `user_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `ai_calls_user_created_idx` ON `ai_calls` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ai_calls_item_idx` ON `ai_calls` (`item_id`);