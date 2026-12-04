CREATE TABLE `agent_actions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`call_id` text NOT NULL,
	`tool` text NOT NULL,
	`args` text NOT NULL,
	`summary` text NOT NULL,
	`status` text NOT NULL,
	`undo` text,
	`error` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`decided_at` integer,
	`undone_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_actions_call_idx` ON `agent_actions` (`user_id`,`call_id`);--> statement-breakpoint
CREATE INDEX `agent_actions_user_created_idx` ON `agent_actions` (`user_id`,`created_at`);