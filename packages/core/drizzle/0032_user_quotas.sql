CREATE TABLE `user_quotas` (
	`user_id` text PRIMARY KEY NOT NULL,
	`max_sources` integer,
	`max_storage_mb` integer,
	`max_ai_budget_usd` real,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
