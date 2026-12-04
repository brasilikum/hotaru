// Admin CLI for accounts and API tokens. Works with sign-up off.
//
//   pnpm user create --email you@example.com --name "You" [--username you] [--admin]
//   pnpm user password --email you@example.com
//   pnpm user token --email you@example.com --name "Laptop CLI" [--scope read|cron|subscribe|write]
//   pnpm user suspend|activate --email someone@example.com
//   pnpm user delete --email someone@example.com --yes
//
// The password is asked for on the terminal, or read from stdin when piped.
// In the container: docker exec -it <container> node /app/packages/core/scripts/user.ts …
// Uses DATABASE_PATH, else apps/web/data/hotaru.db, like the app.
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createAuth } from '../src/auth/auth.ts';
import { createAccount, findUserByEmail, setPassword } from '../src/auth/users.ts';
import { startRuntime, stopRuntime } from '../src/runtime.ts';
import { API_TOKEN_SCOPES, type ApiTokenScope } from '../src/db/schema.ts';
import { deleteAccount, setAccountStatus } from '../src/services/accounts.ts';
import { createApiToken } from '../src/services/api-tokens.ts';

const usage = `Usage:
  user create --email <email> --name <name> [--username <name>] [--admin]
  user password --email <email>
  user token --email <email> --name <token name> [--scope read|cron|subscribe|write]
  user suspend --email <email>      Locks the account out; keeps its data
  user activate --email <email>     Lets a suspended account back in
  user delete --email <email> --yes Deletes the account and everything it owns

Token scopes: read (the default) only reads; cron also starts work such as fetching
a source; subscribe reads, finds and follows feeds (the browser extension); write may
change anything a token may. --write is short for --scope write.`;

const { positionals, values } = parseArgs({
	allowPositionals: true,
	options: {
		email: { type: 'string' },
		name: { type: 'string' },
		username: { type: 'string' },
		admin: { type: 'boolean', default: false },
		scope: { type: 'string' },
		write: { type: 'boolean', default: false },
		yes: { type: 'boolean', default: false },
		help: { type: 'boolean', short: 'h', default: false }
	}
});
const [command] = positionals;

if (values.help || !command || !values.email) {
	console.log(usage);
	process.exit(values.help ? 0 : 1);
}

/** Reads a password without echoing it, or the first line of stdin when piped. */
async function readPassword(prompt: string): Promise<string> {
	const rl = createInterface({
		input: process.stdin,
		output: process.stdout,
		terminal: Boolean(process.stdin.isTTY)
	});
	if (!process.stdin.isTTY) {
		for await (const line of rl) {
			rl.close();
			return line;
		}
		return '';
	}
	const muted = rl as unknown as { _writeToOutput: (s: string) => void };
	const answer = new Promise<string>((resolve) => rl.question(prompt, resolve));
	muted._writeToOutput = (s) => {
		if (s.includes(prompt)) process.stdout.write(prompt);
	};
	const password = await answer;
	rl.close();
	process.stdout.write('\n');
	return password;
}

async function newPassword() {
	const password = await readPassword('Password: ');
	if (process.stdin.isTTY && (await readPassword('Repeat: ')) !== password) {
		throw new Error('The passwords differ.');
	}
	return password;
}

const env = process.env;
const databasePath =
	env.DATABASE_PATH ?? fileURLToPath(new URL('../../../apps/web/data/hotaru.db', import.meta.url));
const { db } = startRuntime({ databasePath });
const auth = createAuth({ db });
const email = values.email;

try {
	switch (command) {
		case 'create': {
			if (!values.name) throw new Error('--name is required.');
			const user = await createAccount(auth, {
				email,
				name: values.name,
				username: values.username,
				password: await newPassword(),
				role: values.admin ? 'admin' : 'user'
			});
			console.log(`Created ${values.admin ? 'admin' : 'user'} ${user.email}.`);
			break;
		}
		case 'password': {
			await setPassword(auth, db, email, await newPassword());
			console.log(`Set a new password for ${email}. Their sessions have ended.`);
			break;
		}
		case 'token': {
			const user = findUserByEmail(db, email);
			if (!user) throw new Error(`No user with the email ${email}.`);
			const scope = values.scope ?? (values.write ? 'write' : 'read');
			if (!API_TOKEN_SCOPES.includes(scope as ApiTokenScope)) {
				throw new Error(`Unknown scope ${scope}. Use ${API_TOKEN_SCOPES.join(', ')}.`);
			}
			const { token, record } = createApiToken(db, user.id, {
				name: values.name ?? 'CLI',
				scope: scope as ApiTokenScope
			});
			console.log(`Token "${record.name}" (${record.scope}). Shown only now:\n${token}`);
			break;
		}
		case 'suspend':
		case 'activate': {
			const user = findUserByEmail(db, email);
			if (!user) throw new Error(`No user with the email ${email}.`);
			// The operator on the server acts as no one, so any account may be suspended but the
			// last admin.
			setAccountStatus(db, '', user.id, command === 'suspend' ? 'suspended' : 'active');
			console.log(
				command === 'suspend'
					? `Suspended ${email}. Their sessions have ended.`
					: `Reactivated ${email}.`
			);
			break;
		}
		case 'delete': {
			const user = findUserByEmail(db, email);
			if (!user) throw new Error(`No user with the email ${email}.`);
			if (!values.yes) throw new Error('This deletes everything of the account. Add --yes.');
			const { sources } = deleteAccount(db, user.id);
			console.log(`Deleted ${email}, and ${sources} sources nobody else followed.`);
			break;
		}
		default:
			console.log(usage);
			process.exitCode = 1;
	}
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
} finally {
	stopRuntime();
}
