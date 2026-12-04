// Test helpers: a migrated in-memory database and users to own things.
import { openDatabase, runMigrations, type Db } from '../db/client.ts';
import { users } from '../db/schema.ts';

export function testDb() {
	const { db, sqlite } = openDatabase(':memory:');
	runMigrations(db);
	return { db, sqlite };
}

/**
 * A user for a test. `admin` may use the instance's OpenRouter key (SI-578); a plain user's AI is
 * off until they set a key of their own.
 */
export function createUser(db: Db, name: string, role: 'user' | 'admin' = 'user') {
	const id = crypto.randomUUID();
	db.insert(users)
		.values({ id, name, email: `${name}@example.test`, role })
		.run();
	return id;
}
