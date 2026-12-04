CREATE TABLE `taste_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`review_id` text NOT NULL,
	`kind` text NOT NULL,
	`target_id` text NOT NULL,
	`name` text NOT NULL,
	`from_weight` real NOT NULL,
	`to_weight` real NOT NULL,
	`votes` integer NOT NULL,
	`status` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`decided_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`review_id`) REFERENCES `taste_reviews`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `taste_changes_user_idx` ON `taste_changes` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `taste_changes_review_idx` ON `taste_changes` (`review_id`);--> statement-breakpoint
CREATE TABLE `taste_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`since` integer NOT NULL,
	`until` integer NOT NULL,
	`votes` integer NOT NULL,
	`labels` integer NOT NULL,
	`agreement` real,
	`summary` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `taste_reviews_user_idx` ON `taste_reviews` (`user_id`,`until`);