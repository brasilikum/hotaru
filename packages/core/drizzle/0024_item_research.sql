CREATE TABLE `item_research` (
	`user_id` text NOT NULL,
	`item_id` text NOT NULL,
	`claims` text NOT NULL,
	`summary` text NOT NULL,
	`facts_adjustment` real DEFAULT 0 NOT NULL,
	`source_count` integer NOT NULL,
	`trigger` text NOT NULL,
	`model` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	PRIMARY KEY(`user_id`, `item_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade
);
