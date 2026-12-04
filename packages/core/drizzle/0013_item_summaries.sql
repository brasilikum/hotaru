CREATE TABLE `item_summaries` (
	`item_id` text NOT NULL,
	`language` text NOT NULL,
	`summary` text NOT NULL,
	`key_points` text DEFAULT '[]' NOT NULL,
	`original_language` text,
	`model` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	PRIMARY KEY(`item_id`, `language`),
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade
);
