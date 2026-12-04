CREATE TABLE `filter_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`conditions` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`expires_at` integer,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `filter_rules_user_idx` ON `filter_rules` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `filter_rules_expires_idx` ON `filter_rules` (`expires_at`) WHERE "filter_rules"."expires_at" is not null;--> statement-breakpoint
ALTER TABLE `user_items` ADD `muted_by` text REFERENCES filter_rules(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `user_items` ADD `muted_at` integer;--> statement-breakpoint
CREATE INDEX `user_items_muted_idx` ON `user_items` (`muted_by`) WHERE "user_items"."muted_by" is not null;