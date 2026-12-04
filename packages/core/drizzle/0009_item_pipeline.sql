CREATE TABLE `item_pipeline` (
	`user_id` text NOT NULL,
	`item_id` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`batch_id` text,
	`runs` integer DEFAULT 1 NOT NULL,
	`error` text,
	`started_at` integer,
	`finished_at` integer,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	PRIMARY KEY(`user_id`, `item_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`batch_id`) REFERENCES `pipeline_batches`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `item_pipeline_queue_idx` ON `item_pipeline` (`status`,`batch_id`);--> statement-breakpoint
CREATE INDEX `item_pipeline_user_updated_idx` ON `item_pipeline` (`user_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `item_pipeline_batch_idx` ON `item_pipeline` (`batch_id`);--> statement-breakpoint
CREATE INDEX `item_pipeline_item_idx` ON `item_pipeline` (`item_id`);--> statement-breakpoint
CREATE TABLE `item_pipeline_steps` (
	`user_id` text NOT NULL,
	`item_id` text NOT NULL,
	`stage` text NOT NULL,
	`status` text NOT NULL,
	`reason` text,
	`error` text,
	`note` text,
	`finished_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	PRIMARY KEY(`user_id`, `item_id`, `stage`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `pipeline_batches` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` integer,
	`status` text DEFAULT 'queued' NOT NULL,
	`item_count` integer NOT NULL,
	`stage` text,
	`error` text,
	`started_at` integer,
	`finished_at` integer,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `pipeline_batches_status_idx` ON `pipeline_batches` (`status`);--> statement-breakpoint
CREATE INDEX `user_items_created_idx` ON `user_items` (`created_at`);