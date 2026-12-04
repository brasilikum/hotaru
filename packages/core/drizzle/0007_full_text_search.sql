ALTER TABLE `items` ADD `search_rowid` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `items_search_rowid_idx` ON `items` (`search_rowid`);--> statement-breakpoint
-- Full-text search (SI-530). Not in schema.ts: drizzle-kit can't describe virtual tables or
-- triggers. html_text() is registered on every connection by openDatabase() (db/client.ts).
UPDATE `items` SET `search_rowid` = rowid;--> statement-breakpoint
CREATE VIRTUAL TABLE `items_fts` USING fts5(
	title, body, author, source,
	tokenize = 'unicode61 remove_diacritics 2',
	prefix = '2 3'
);--> statement-breakpoint
INSERT INTO `items_fts` (rowid, title, body, author, source)
	SELECT i.search_rowid, i.title, html_text(coalesce(i.content, i.excerpt)), i.author, s.title
	FROM `items` i JOIN `sources` s ON s.id = i.source_id;--> statement-breakpoint
CREATE TRIGGER `items_search_insert` AFTER INSERT ON `items` BEGIN
	UPDATE `items` SET search_rowid = (SELECT coalesce(max(search_rowid), 0) + 1 FROM `items`)
		WHERE id = new.id;
	INSERT INTO `items_fts` (rowid, title, body, author, source)
		SELECT i.search_rowid, new.title, html_text(coalesce(new.content, new.excerpt)), new.author,
			(SELECT title FROM `sources` WHERE id = new.source_id)
		FROM `items` i WHERE i.id = new.id;
END;--> statement-breakpoint
CREATE TRIGGER `items_search_update` AFTER UPDATE OF title, author, excerpt, content ON `items`
	WHEN old.title IS NOT new.title OR old.author IS NOT new.author
		OR old.excerpt IS NOT new.excerpt OR old.content IS NOT new.content
BEGIN
	UPDATE `items_fts` SET title = new.title, author = new.author,
		body = html_text(coalesce(new.content, new.excerpt))
		WHERE rowid = new.search_rowid;
END;--> statement-breakpoint
CREATE TRIGGER `items_search_delete` AFTER DELETE ON `items` BEGIN
	DELETE FROM `items_fts` WHERE rowid = old.search_rowid;
END;--> statement-breakpoint
CREATE TRIGGER `sources_search_title` AFTER UPDATE OF title ON `sources`
	WHEN old.title IS NOT new.title
BEGIN
	UPDATE `items_fts` SET source = new.title
		WHERE rowid IN (SELECT search_rowid FROM `items` WHERE source_id = new.id);
END;
