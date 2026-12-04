ALTER TABLE `items` ADD `video_kind` text;--> statement-breakpoint
-- Items fetched before SI-526: the feed's link tells Shorts apart. Live streams can't be told from the feed.
UPDATE `items` SET `video_kind` = CASE WHEN `url` LIKE 'https://www.youtube.com/shorts/%' THEN 'short' ELSE 'video' END WHERE `source_id` IN (SELECT `id` FROM `sources` WHERE `type` = 'youtube');
