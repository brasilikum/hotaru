// Data isolation between accounts (SI-563): every API route, called by one user with another
// user's IDs, neither shows nor changes the other's data. Driven by the SDK's capability list,
// like the parity test: a new route without a case here fails the suite.
//
// Alice owns one of each thing, and everything she names carries CANARY. Bob calls every route
// with Alice's IDs in its path, body or query. Each call must answer without CANARY in it, a route
// with an ID of Alice's in its path must refuse (4xx), and Alice's rows must be the same after
// the call as before it.
import {
	addItems,
	createAccount,
	createActionRule,
	createApiToken,
	createCheck,
	createFilterRule,
	createKeyword,
	createTag,
	registerDevice,
	rotateFeedToken,
	runAgentTool,
	runtime,
	saveView,
	startImport,
	startRuntime,
	streamEvents,
	subscribe,
	updateItemState
} from '@hotaru/core';
import { capabilities, type Capability } from '@hotaru/sdk';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import { beforeAll, describe, expect, it } from 'vitest';
import { getAuth } from './auth.ts';

const CANARY = 'alice-canary-7f3e';

type Handler = (event: unknown) => Promise<Response> | Response;
const routes = import.meta.glob<Record<string, Handler>>('../../routes/**/+server.ts');

/** /api/v1/items/{id} → ../../routes/api/v1/items/[id]/+server.ts */
const routeFile = (path: string) =>
	`../../routes${path.replace(/\{([^}]+)\}/g, '[$1]')}/+server.ts`;
const routeId = (path: string) => path.replace(/\{([^}]+)\}/g, '[$1]');

interface Alice {
	userId: string;
	sourceId: string;
	subscriptionId: string;
	itemId: string;
	storyId: string;
	tagId: string;
	keywordId: string;
	filterId: string;
	ruleId: string;
	checkId: string;
	viewId: string;
	tokenId: string;
	actionId: string;
	tasteChangeId: string;
	importId: string;
	feedToken: string;
	deviceId: string;
}

let alice: Alice;
let bob: { id: string; name: string; email: string; username: string | null; role: 'user' };

function insertUser(name: string) {
	const id = crypto.randomUUID();
	runtime()
		.sqlite.prepare('insert into users (id, name, email) values (?, ?, ?)')
		.run(id, name, `${name}@example.test`);
	return id;
}

function seedAlice(): Alice {
	const { db, sqlite } = runtime();
	const userId = insertUser(`alice ${CANARY}`);
	const { source, subscription } = subscribe(db, userId, {
		type: 'rss',
		url: `https://alice.example.test/${CANARY}.xml`,
		title: `Feed ${CANARY}`,
		tags: [`tag-${CANARY}`]
	});
	sqlite.prepare('update sources set title = ? where id = ?').run(`Source ${CANARY}`, source.id);
	addItems(db, source.id, [
		{
			guid: 'one',
			url: `https://alice.example.test/${CANARY}/1`,
			title: `Item ${CANARY}`,
			content: `<p>Text ${CANARY}</p>`,
			publishedAt: new Date()
		}
	]);
	const itemId = (
		sqlite.prepare('select id from items where source_id = ?').get(source.id) as { id: string }
	).id;
	updateItemState(db, userId, itemId, { starred: true, vote: 1, labels: ['signal'] });

	const storyId = crypto.randomUUID();
	sqlite.prepare('insert into stories (id, title) values (?, ?)').run(storyId, `Story ${CANARY}`);
	sqlite.prepare('update items set story_id = ? where id = ?').run(storyId, itemId);
	sqlite
		.prepare(
			'insert into story_follows (user_id, story_id, followed_at, seen_at) values (?, ?, ?, ?)'
		)
		.run(userId, storyId, Date.now(), Date.now());

	const tag = createTag(db, userId, {
		name: `other-${CANARY}`,
		subscriptionIds: [subscription.id]
	});
	const keyword = createKeyword(db, userId, { name: `keyword-${CANARY}`, weight: 40 });
	const filter = createFilterRule(db, userId, {
		name: `Filter ${CANARY}`,
		conditions: [{ type: 'text', field: 'title', value: `mute-${CANARY}` }]
	});
	const rule = createActionRule(db, userId, {
		name: `Rule ${CANARY}`,
		conditions: [{ type: 'source', sourceId: source.id }],
		actions: [{ type: 'star' }]
	});
	const check = createCheck(db, userId, {
		name: `Check ${CANARY}`,
		icon: 'scale',
		type: 'scale',
		question: `Question ${CANARY}?`,
		low: 'Low',
		high: 'High'
	});
	const view = saveView(db, userId, {
		title: `View ${CANARY}`,
		spec: { title: `View ${CANARY}`, blocks: [{ type: 'card_list', item_ids: [itemId] }] }
	});
	const { record: token } = createApiToken(db, userId, { name: `Token ${CANARY}`, scope: 'read' });
	const action = runAgentTool(
		db,
		userId,
		'delete_keyword',
		{ name: `keyword-${CANARY}` },
		'call-1'
	);
	const actionId = action.action?.id;
	if (!actionId) throw new Error('The agent action wasn’t recorded.');

	const reviewId = crypto.randomUUID();
	const now = Date.now();
	sqlite
		.prepare(
			`insert into taste_reviews (id, user_id, since, until, votes, labels, summary)
			 values (?, ?, ?, ?, 1, 0, ?)`
		)
		.run(reviewId, userId, now - 86_400_000, now, `Review ${CANARY}`);
	const tasteChangeId = crypto.randomUUID();
	sqlite
		.prepare(
			`insert into taste_changes (id, user_id, review_id, kind, target_id, name, from_weight,
			 to_weight, votes, status) values (?, ?, ?, 'keyword', ?, ?, 0, 60, 3, 'proposed')`
		)
		.run(tasteChangeId, userId, reviewId, keyword.id, `keyword-${CANARY}`);

	const importJob = startImport(db, userId, '<opml version="2.0"><body></body></opml>', {
		fileName: `${CANARY}.opml`
	});
	const feedToken = rotateFeedToken(db, userId, 'starred').token;
	// Her own OpenRouter key (SI-564). Only its hint is ever shown: here, the canary.
	sqlite
		.prepare('insert into user_model_keys (user_id, credentials, hint) values (?, ?, ?)')
		.run(userId, `v1.${CANARY}`, CANARY);
	// A device for her push notifications (SI-583): its address is secret, like a token.
	const device = registerDevice(db, userId, {
		endpoint: `https://push.example.test/${CANARY}`,
		keys: { p256dh: `key-${CANARY}`, auth: `auth-${CANARY}` },
		label: `Phone ${CANARY}`
	});

	return {
		userId,
		sourceId: source.id,
		subscriptionId: subscription.id,
		itemId,
		storyId,
		tagId: tag.id,
		keywordId: keyword.id,
		filterId: filter.id,
		ruleId: rule.id,
		checkId: check.id,
		viewId: view.id,
		tokenId: token.id,
		actionId,
		tasteChangeId,
		importId: importJob.id,
		feedToken,
		deviceId: device.id
	};
}

/** Everything of Alice's: her rows in every table with a user_id, and what only she follows. */
function aliceRows(): string {
	const { sqlite } = runtime();
	const tables = sqlite
		.prepare(
			"select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '\\_\\_%' escape '\\'"
		)
		.all() as { name: string }[];
	const rows: Record<string, unknown[]> = {};
	for (const { name } of tables) {
		const columns = (
			sqlite.prepare(`pragma table_info("${name}")`).all() as { name: string }[]
		).map((c) => c.name);
		if (columns.includes('user_id')) {
			rows[name] = sqlite
				.prepare(`select * from "${name}" where user_id = ?`)
				.all(alice.userId)
				.map((row) => JSON.stringify(row))
				.sort();
		}
	}
	const one = (sql: string, ...args: string[]) => sqlite.prepare(sql).all(...args);
	rows.users = one('select * from users where id = ?', alice.userId);
	rows.sources = one('select * from sources where id = ?', alice.sourceId);
	rows.items = one('select * from items where source_id = ?', alice.sourceId);
	rows.stories = one('select * from stories where id = ?', alice.storyId);
	rows.subscription_tags = one(
		'select * from subscription_tags where subscription_id = ? order by tag_id',
		alice.subscriptionId
	);
	return JSON.stringify(rows);
}

/**
 * How Bob calls a route, and what to expect. `denied`: the route names something of Alice's and
 * must refuse. `own`: the route acts on Bob's own data; it may succeed, but shows nothing of
 * Alice's and changes nothing of hers. `skip`: tested elsewhere, with the reason.
 */
type Case =
	| {
			expect: 'denied' | 'own';
			params?: (a: Alice) => Record<string, string>;
			body?: (a: Alice) => unknown;
			query?: (a: Alice) => Record<string, string>;
	  }
	| { expect: 'skip'; reason: string };

const id = (key: keyof Alice) => (a: Alice) => ({ id: a[key] });
const own: Case = { expect: 'own' };
/** An address the outgoing-request guard refuses without a lookup, so nothing is fetched. */
const LOCAL_URL = 'http://127.0.0.1:9/feed';
const RECIPE = { mode: 'list', item: 'article', content: 'p' };

const CASES: Record<string, Case> = {
	health: own,
	openApi: own,
	me: own,
	preferences: own,
	updatePreferences: { expect: 'own', body: () => ({ hideShorts: true }) },
	apiTokens: own,
	createApiToken: { expect: 'own', body: () => ({ name: 'Bob', scope: 'read' }) },
	revokeApiToken: { expect: 'denied', params: id('tokenId') },
	starredFeed: own,
	rotateStarredFeed: own,
	disableStarredFeed: own,
	events: { expect: 'skip', reason: 'a stream that stays open: see "live events" below' },
	chatEvents: {
		expect: 'skip',
		reason: 'needs the chat runtime: packages/core/src/agent/chat.spec.ts'
	},
	exportOpml: own,
	importOpml: { expect: 'own', body: () => '<opml version="2.0"><body></body></opml>' },
	importJob: { expect: 'denied', params: id('importId') },
	subscriptions: own,
	subscription: { expect: 'denied', params: id('subscriptionId') },
	subscribe: { expect: 'own', body: () => ({ url: LOCAL_URL }) },
	updateSubscription: {
		expect: 'denied',
		params: id('subscriptionId'),
		body: () => ({ paused: true })
	},
	unsubscribe: { expect: 'denied', params: id('subscriptionId') },
	unsubscribeDead: { expect: 'own', body: (a) => ({ subscriptionIds: [a.subscriptionId] }) },
	discover: { expect: 'own', body: () => ({ url: LOCAL_URL }) },
	previewSource: { expect: 'own', body: () => ({ url: LOCAL_URL, recipe: RECIPE }) },
	suggestRecipe: { expect: 'own', body: () => ({ url: LOCAL_URL }) },
	setRecipe: {
		expect: 'denied',
		params: id('subscriptionId'),
		body: () => ({ recipe: RECIPE })
	},
	refreshSource: { expect: 'denied', params: id('sourceId') },
	stream: own,
	newItems: { expect: 'own', query: () => ({ since: new Date(0).toISOString() }) },
	markAllRead: { expect: 'own', body: (a) => ({ tag: a.tagId, keyword: a.keywordId }) },
	markRead: { expect: 'own', body: (a) => ({ itemIds: [a.itemId], read: true }) },
	addLink: { expect: 'own', body: () => ({ url: LOCAL_URL }) },
	item: { expect: 'denied', params: id('itemId') },
	updateItem: {
		expect: 'denied',
		params: id('itemId'),
		body: () => ({ starred: false, vote: -1 })
	},
	transcript: { expect: 'denied', params: id('itemId') },
	loadFullArticle: { expect: 'denied', params: id('itemId') },
	researchItem: { expect: 'denied', params: id('itemId') },
	rerunPipeline: { expect: 'denied', params: id('itemId') },
	search: { expect: 'own', query: (a) => ({ q: CANARY, source: a.sourceId }) },
	labels: own,
	stories: own,
	story: { expect: 'denied', params: id('storyId') },
	updateStory: { expect: 'denied', params: id('storyId'), body: () => ({ following: false }) },
	tags: own,
	tag: { expect: 'denied', params: id('tagId') },
	createTag: { expect: 'own', body: (a) => ({ name: 'bob', subscriptionIds: [a.subscriptionId] }) },
	renameTag: { expect: 'denied', params: id('tagId'), body: () => ({ name: 'renamed' }) },
	deleteTag: { expect: 'denied', params: id('tagId') },
	mergeTags: { expect: 'own', body: (a) => ({ tagIds: [a.tagId], name: 'merged' }) },
	keywords: own,
	keyword: { expect: 'denied', params: id('keywordId') },
	createKeyword: { expect: 'own', body: () => ({ name: 'bob keyword' }) },
	updateKeyword: { expect: 'denied', params: id('keywordId'), body: () => ({ weight: -50 }) },
	deleteKeyword: { expect: 'denied', params: id('keywordId') },
	mergeKeywords: { expect: 'own', body: (a) => ({ keywordIds: [a.keywordId], name: 'merged' }) },
	topics: own,
	groupTopics: { expect: 'own', body: () => ({ ifDue: true }) },
	taste: own,
	runTasteReview: own,
	decideTasteChange: {
		expect: 'denied',
		params: id('tasteChangeId'),
		body: () => ({ action: 'apply' })
	},
	chat: { expect: 'skip', reason: 'needs the chat runtime: packages/core/src/agent/chat.spec.ts' },
	sendChat: {
		expect: 'skip',
		reason: 'needs the chat runtime: packages/core/src/agent/chat.spec.ts'
	},
	agentTools: own,
	agentActions: own,
	// Undo, since confirming needs the chat runtime; confirm and cancel: packages/core/src/agent/tools.spec.ts.
	decideAgentAction: { expect: 'denied', params: id('actionId'), body: () => ({ action: 'undo' }) },
	resolveView: {
		expect: 'own',
		body: (a) => ({ spec: { title: 'Bob', blocks: [{ type: 'card_list', item_ids: [a.itemId] }] } })
	},
	savedViews: own,
	savedView: { expect: 'denied', params: id('viewId') },
	saveView: {
		expect: 'own',
		body: (a) => ({ spec: { title: 'Bob', blocks: [{ type: 'story', item_id: a.itemId }] } })
	},
	updateView: { expect: 'denied', params: id('viewId'), body: () => ({ title: 'renamed' }) },
	deleteView: { expect: 'denied', params: id('viewId') },
	checks: own,
	check: { expect: 'denied', params: id('checkId') },
	createCheck: {
		expect: 'own',
		body: () => ({ name: 'Bob', icon: 'scale', type: 'yesno', question: 'Is it?' })
	},
	updateCheck: { expect: 'denied', params: id('checkId'), body: () => ({ enabled: false }) },
	deleteCheck: { expect: 'denied', params: id('checkId') },
	previewCheck: {
		expect: 'own',
		body: () => ({ name: 'Bob', icon: 'scale', type: 'yesno', question: 'Is it?' })
	},
	filters: own,
	filter: { expect: 'denied', params: id('filterId') },
	createFilter: {
		expect: 'own',
		body: (a) => ({ conditions: [{ type: 'source', sourceId: a.sourceId }] })
	},
	updateFilter: { expect: 'denied', params: id('filterId'), body: () => ({ enabled: false }) },
	deleteFilter: { expect: 'denied', params: id('filterId') },
	previewFilter: {
		expect: 'own',
		body: (a) => ({ conditions: [{ type: 'source', sourceId: a.sourceId }], ruleId: a.filterId })
	},
	actionRules: own,
	actionRule: { expect: 'denied', params: id('ruleId') },
	createActionRule: {
		expect: 'own',
		body: (a) => ({
			conditions: [{ type: 'source', sourceId: a.sourceId }],
			actions: [{ type: 'read' }]
		})
	},
	updateActionRule: { expect: 'denied', params: id('ruleId'), body: () => ({ enabled: false }) },
	deleteActionRule: { expect: 'denied', params: id('ruleId') },
	previewActionRule: {
		expect: 'own',
		body: (a) => ({
			conditions: [{ type: 'source', sourceId: a.sourceId }],
			actions: [{ type: 'read' }]
		})
	},
	raindrop: own,
	connectRaindrop: { expect: 'skip', reason: 'checks the token with Raindrop: Bob’s own row' },
	updateRaindrop: { expect: 'own', body: () => ({ askOnSave: true }) },
	disconnectRaindrop: own,
	raindropChoices: own,
	raindropSave: { expect: 'denied', params: id('itemId') },
	saveToRaindrop: { expect: 'denied', params: id('itemId'), body: () => ({}) },
	readwise: own,
	connectReadwise: { expect: 'skip', reason: 'checks the token with Readwise: Bob’s own row' },
	updateReadwise: { expect: 'own', body: () => ({ longReadMinutes: 5 }) },
	disconnectReadwise: own,
	readwiseSave: { expect: 'denied', params: id('itemId') },
	sendToReadwise: { expect: 'denied', params: id('itemId'), body: () => ({}) },
	mymind: own,
	connectMymind: { expect: 'skip', reason: 'checks the key with MyMind: Bob’s own row' },
	updateMymind: { expect: 'own', body: () => ({ longReadMinutes: 5 }) },
	disconnectMymind: own,
	mymindSpaces: own,
	mymindSave: { expect: 'denied', params: id('itemId') },
	sendToMymind: { expect: 'denied', params: id('itemId'), body: () => ({}) },
	pipeline: own,
	setPipelineStages: { expect: 'own', body: () => ({ stages: {} }) },
	// Only the caller's own items run again, whatever statuses they name.
	rerunPipelineAll: { expect: 'own', body: () => ({ statuses: ['failed'] }) },
	costs: own,
	setAiBudget: { expect: 'own', body: () => ({ budgetUsd: 1 }) },
	estimateCost: { expect: 'own', query: () => ({ items: '10' }) },
	gateSettings: own,
	setGateSettings: { expect: 'own', body: () => ({ threshold: 0.5 }) },
	rankingSettings: own,
	setRankingSettings: { expect: 'own', body: () => ({ halfLifeHours: 12 }) },
	summarySettings: own,
	setSummarySettings: { expect: 'own', body: () => ({ language: 'de' }) },
	stats: own,
	exportAccount: own,
	deleteAccount: { expect: 'denied', body: () => ({ password: 'not-bobs-password' }) },
	changePassword: {
		expect: 'denied',
		body: () => ({ currentPassword: 'not-bobs-password', newPassword: 'a long new password' })
	},
	adminAccounts: { expect: 'denied' },
	updateAdminAccount: {
		expect: 'denied',
		params: id('userId'),
		body: () => ({ status: 'suspended', limits: { maxSources: 0 } })
	},
	deleteAdminAccount: { expect: 'denied', params: id('userId') },
	setDefaultQuotas: { expect: 'denied', body: () => ({ maxSources: 0 }) },
	registration: { expect: 'denied' },
	setRegistrationMode: { expect: 'denied', body: () => ({ mode: 'open' }) },
	createInvite: { expect: 'denied', body: () => ({ email: null }) },
	revokeInvite: { expect: 'denied', params: () => ({ id: 'an-invite' }) },
	notificationSettings: own,
	updateNotificationSettings: { expect: 'own', body: () => ({ badge: true, minSignal: 0.5 }) },
	pushDevices: own,
	// Bob's own browser. The same address as another account's device takes it over: one browser
	// gets one account's pushes (docs/notifications.md); push addresses are never shown.
	registerPushDevice: {
		expect: 'own',
		body: () => ({
			endpoint: 'https://push.example.test/bob',
			keys: { p256dh: 'bob-key', auth: 'bob-auth' },
			label: 'Bob’s phone'
		})
	},
	removePushDevice: { expect: 'denied', params: id('deviceId') },
	testPush: { expect: 'own', body: (a) => ({ deviceId: a.deviceId }) },
	modelKey: own,
	setModelKey: { expect: 'skip', reason: 'checks the key with OpenRouter: Bob’s own row' },
	deleteModelKey: own
};

/** Calls a route's handler as Bob, the way SvelteKit would after the hooks let him in. */
async function call(
	capability: Pick<Capability, 'method' | 'path'>,
	test: { params?: Record<string, string>; body?: unknown; query?: Record<string, string> },
	user = bob
): Promise<{ status: number; text: string }> {
	const load = routes[routeFile(capability.path)];
	if (!load) throw new Error(`No route file for ${capability.path}`);
	const handler = (await load())[capability.method];
	if (!handler) throw new Error(`${capability.path} has no ${capability.method}`);

	const params = test.params ?? {};
	const path = capability.path.replace(/\{([^}]+)\}/g, (_, name: string) => params[name] ?? '');
	const url = new URL(`http://hotaru.test${path}`);
	for (const [key, value] of Object.entries(test.query ?? {})) url.searchParams.set(key, value);
	const body =
		test.body === undefined
			? undefined
			: typeof test.body === 'string'
				? test.body
				: JSON.stringify(test.body);
	const controller = new AbortController();
	const request = new Request(url, {
		method: capability.method,
		body,
		headers: body === undefined ? {} : { 'content-type': 'application/json' },
		signal: controller.signal
	});
	const event = {
		params,
		url,
		request,
		route: { id: routeId(capability.path) },
		locals: { user, authMethod: 'session', tokenScope: null },
		getClientAddress: () => '127.0.0.1',
		setHeaders: () => {},
		cookies: { get: () => undefined, getAll: () => [], set() {}, delete() {}, serialize: () => '' },
		fetch: () => Promise.reject(new Error('No fetch in tests')),
		platform: undefined,
		isDataRequest: false,
		isSubRequest: false,
		isRemoteRequest: false,
		tracing: { enabled: false, root: {}, current: {} }
	};
	try {
		const response = await handler(event);
		const text = response.headers.get('content-type')?.includes('event-stream')
			? ''
			: await response.text();
		controller.abort();
		return { status: response.status, text };
	} catch (error) {
		controller.abort();
		if (isHttpError(error)) return { status: error.status, text: JSON.stringify(error.body) };
		if (isRedirect(error)) return { status: error.status, text: error.location };
		// A thrown error would be a 500 for the client: a failure, but not a leak. Shown, so
		// a crash isn't mistaken for a refusal.
		return { status: 500, text: String(error) };
	}
}

beforeAll(() => {
	process.env.BETTER_AUTH_SECRET ??= 'isolation-test-secret-isolation-test-secret';
	startRuntime({ databasePath: ':memory:' });
	alice = seedAlice();
	const bobId = insertUser('bob');
	subscribe(runtime().db, bobId, { type: 'rss', url: 'https://bob.example.test/feed.xml' });
	bob = { id: bobId, name: 'bob', email: 'bob@example.test', username: null, role: 'user' };
});

describe('isolation between accounts', () => {
	it('has a case for every API capability', () => {
		expect(Object.keys(CASES).sort()).toEqual(capabilities.map((c) => c.id).sort());
	});

	const tested = capabilities.filter((c) => CASES[c.id]?.expect !== 'skip');
	it.each(tested.map((c) => [`${c.method} ${c.path} (${c.id})`, c] as const))(
		'%s shows and changes nothing of another account',
		async (_, capability) => {
			const test = CASES[capability.id]!;
			if (test.expect === 'skip') return;
			const before = aliceRows();
			const response = await call(capability, {
				params: test.params?.(alice),
				body: test.body?.(alice),
				query: test.query?.(alice)
			});
			expect(response.text).not.toContain(CANARY);
			// A refusal is about the owner (404, or 403), not a body the route didn't take (400):
			// a 400 would pass without the owner check ever running. The same for Bob's own
			// requests: each case sends a body the route accepts.
			if (test.expect === 'denied') expect([403, 404], response.text).toContain(response.status);
			else expect(response.status, response.text).not.toBe(400);
			// 503: needs the pipeline, which tests don't run. A 500 is a crash.
			expect(response.status, response.text).not.toBe(500);
			expect(aliceRows()).toBe(before);
		}
	);

	it('lists its skipped capabilities with a reason', () => {
		const skipped = Object.entries(CASES).filter(([, c]) => c.expect === 'skip');
		for (const [, test] of skipped) expect(test.expect === 'skip' && test.reason).toBeTruthy();
	});
});

describe('the admin API', () => {
	it('is for admins in a browser only', () => {
		const admin = capabilities.filter((c) => c.path.startsWith('/api/v1/admin/'));
		expect(admin.length).toBeGreaterThan(0);
		for (const capability of admin) {
			expect(capability, capability.id).toMatchObject({ admin: true, scope: 'session' });
		}
		expect(
			capabilities.filter((c) => 'admin' in c && !c.path.startsWith('/api/v1/admin/'))
		).toEqual([]);
	});

	it('shows an admin every account', async () => {
		const response = await call(
			{ method: 'GET', path: '/api/v1/admin/accounts' },
			{},
			{ ...bob, role: 'admin' as 'user' }
		);
		expect(response.status).toBe(200);
		expect(response.text).toContain(CANARY);
	});

	it('doesn’t let an admin delete their own account without the password', async () => {
		const admin = { ...bob, role: 'admin' as 'user' };
		const response = await call(
			{ method: 'DELETE', path: '/api/v1/admin/accounts/{id}' },
			{ params: { id: bob.id } },
			admin
		);
		expect(response.status).toBe(403);
		expect(runtime().sqlite.prepare('select id from users where id = ?').get(bob.id)).toBeTruthy();
	});
});

describe('deleting your own account', () => {
	it('needs your password, and then leaves nothing of you', async () => {
		const { db, sqlite } = runtime();
		const carol = await createAccount(getAuth(), {
			email: 'carol@example.test',
			name: 'carol',
			password: 'carols-long-password'
		});
		subscribe(db, carol.id, { type: 'rss', url: 'https://carol.example.test/feed.xml' });
		const me = {
			id: carol.id,
			name: 'carol',
			email: carol.email,
			username: null,
			role: 'user' as const
		};
		const remove = { method: 'DELETE', path: '/api/v1/me' } as const;

		expect((await call(remove, { body: { password: 'wrong-password-12' } }, me)).status).toBe(403);
		expect((await call(remove, { body: { password: 'carols-long-password' } }, me)).status).toBe(
			204
		);
		expect(sqlite.prepare('select * from users where id = ?').all(carol.id)).toEqual([]);
		expect(
			sqlite
				.prepare('select * from sources where url = ?')
				.all('https://carol.example.test/feed.xml')
		).toEqual([]);
	});
});

describe('routes outside the API', () => {
	it('serves an item’s image only to its readers', async () => {
		const response = await call(
			{ method: 'GET', path: '/images/{itemId}' },
			{ params: { itemId: alice.itemId } }
		);
		expect(response.status).toBe(404);
	});

	it('opens the starred feed only with its own token, not an API token or a guess', async () => {
		const feed = { method: 'GET', path: '/feeds/starred/{token}' } as const;
		const guessed = await call(feed, { params: { token: 'hotaru_feed_guess' } });
		expect(guessed.status).toBe(404);
		expect(guessed.text).not.toContain(CANARY);
		const real = await call(feed, { params: { token: alice.feedToken } });
		expect(real.status).toBe(200);
		expect(real.text).toContain(CANARY);
	});
});

describe('live events', () => {
	it('sends a user only their own new items', async () => {
		const load = routes[routeFile('/api/v1/events')]!;
		const handler = (await load()).GET!;
		const controller = new AbortController();
		const response = await handler({
			locals: { user: bob },
			request: new Request('http://hotaru.test/api/v1/events', { signal: controller.signal })
		});
		const reader = response.body!.getReader();
		const decoder = new TextDecoder();
		let text = decoder.decode((await reader.read()).value);
		streamEvents.emit('items', { userId: alice.userId, count: 7 });
		streamEvents.emit('items', { userId: bob.id, count: 1 });
		text += decoder.decode((await reader.read()).value);
		controller.abort();
		expect(text).toContain('"count":1');
		expect(text).not.toContain('"count":7');
	});
});
