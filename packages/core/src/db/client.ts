import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { MigrationMeta } from 'drizzle-orm/migrator';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { htmlToText } from '../feeds/normalize.ts';
import { matchesPhrase } from '../services/filter-match.ts';
import { migrations as embeddedMigrations } from './migrations.gen.ts';
import * as schema from './schema.ts';

export const DEFAULT_DATABASE_PATH = './data/hotaru.db';

/**
 * Opens the app database (hotaru.db) with the pragmas Hotaru relies on.
 * pi-durable keeps its own file: docs/architecture/decisions/ADR-0002-app-data-and-pi-durable-in-separate-sqlite-files.md
 */
export function openDatabase(path: string = DEFAULT_DATABASE_PATH) {
	if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });

	const sqlite = new Database(path);
	sqlite.pragma('journal_mode = WAL');
	sqlite.pragma('foreign_keys = ON');
	sqlite.pragma('busy_timeout = 5000');
	sqlite.pragma('synchronous = NORMAL');
	// The full-text index's triggers call this to index an item's text, not its HTML (SI-530).
	// Any connection that writes items needs it, so every connection gets it.
	sqlite.function('html_text', { deterministic: true }, (html: unknown) =>
		typeof html === 'string' ? htmlToText(html) : null
	);
	// Filter rules (SI-554) match their words with it, as whole words in any case.
	sqlite.function('mute_match', { deterministic: true }, (text: unknown, phrase: unknown) =>
		typeof text === 'string' && typeof phrase === 'string' && matchesPhrase(text, phrase) ? 1 : 0
	);

	return { sqlite, db: drizzle(sqlite, { schema }) };
}

export type Db = ReturnType<typeof openDatabase>['db'];

/** Drizzle's own migration routine. Not in its public types; client.spec.ts guards it. */
interface Migratable {
	dialect: { migrate(migrations: MigrationMeta[], session: unknown, config: object): void };
	session: unknown;
}

/**
 * Applies the migrations embedded in migrations.gen.ts. They ship inside the server bundle, so
 * the build never needs the drizzle/ folder. Same bookkeeping table as drizzle-orm's migrate().
 */
export function runMigrations(db: Db, migrations: MigrationMeta[] = embeddedMigrations) {
	const { dialect, session } = db as unknown as Migratable;
	dialect.migrate(migrations, session, {});
}

/**
 * For write transactions: take the write lock at the start. A deferred transaction that reads
 * first and writes later fails at once (SQLITE_BUSY, no busy_timeout) when another connection
 * wrote in between, e.g. the `pnpm feeds` or `pnpm user` CLI next to the running server.
 */
export const IMMEDIATE = { behavior: 'immediate' } as const;
