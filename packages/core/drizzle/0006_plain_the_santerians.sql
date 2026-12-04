ALTER TABLE `items` ADD `content_extracted_at` integer;--> statement-breakpoint
ALTER TABLE `items` ADD `extraction_error` text;--> statement-breakpoint
ALTER TABLE `subscriptions` ADD `full_article` integer DEFAULT false NOT NULL;