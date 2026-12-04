import { readMigrationFiles } from 'drizzle-orm/migrator';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { runtime, startRuntime, stopRuntime } from '../runtime.ts';
import { openDatabase, runMigrations } from './client.ts';
import { migrations } from './migrations.gen.ts';
import { instanceSettings } from './schema.ts';

const tempDb = () => join(mkdtempSync(join(tmpdir(), 'hotaru-')), 'hotaru.db');

afterEach(() => stopRuntime());

describe('openDatabase', () => {
	it('enables WAL and foreign keys', () => {
		const { sqlite } = openDatabase(tempDb());
		expect(sqlite.pragma('journal_mode', { simple: true })).toBe('wal');
		expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
		sqlite.close();
	});

	it('applies the migrations once, with drizzle-orm bookkeeping', () => {
		const path = tempDb();
		const first = openDatabase(path);
		runMigrations(first.db);
		first.db.insert(instanceSettings).values({ key: 'signup', value: 'closed' }).run();
		first.sqlite.close();

		const again = openDatabase(path);
		runMigrations(again.db);
		expect(again.db.select().from(instanceSettings).all()).toMatchObject([
			{ key: 'signup', value: 'closed' }
		]);
		const applied = again.sqlite.prepare('select hash from __drizzle_migrations').all();
		expect(applied).toHaveLength(migrations.length);
		again.sqlite.close();
	});
});

describe('migrations.gen.ts', () => {
	it('matches drizzle/ (run `pnpm db:generate` if this fails)', () => {
		const folder = fileURLToPath(new URL('../../drizzle', import.meta.url));
		expect(migrations).toEqual(readMigrationFiles({ migrationsFolder: folder }));
	});
});

describe('startRuntime', () => {
	it('starts once per process', () => {
		const first = startRuntime({ databasePath: tempDb() });
		expect(startRuntime({ databasePath: tempDb() })).toBe(first);
		expect(runtime()).toBe(first);
	});

	it('refuses access before it starts', () => {
		expect(() => runtime()).toThrow(/not been started/);
	});
});
