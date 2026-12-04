// GitHub releases as a source type (SI-557): follow a repository, and its latest release is a
// card in the stream, with the release notes for the AI stages to summarize. docs/source-types.md
import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { IMMEDIATE, type Db } from '../db/client.ts';
import { itemPipeline, itemPipelineSteps, items, userItems } from '../db/schema.ts';
import { FeedFetchError } from './http.ts';
import { normalizeEntries, textToHtml, type RawEntry } from './parse.ts';
import { fetchThroughPool, type FetchFeedOptions, type FeedResult } from './refresh.ts';

export interface GithubOptions {
	/**
	 * A GitHub token, for 5,000 requests an hour instead of 60 per IP address. Any token works;
	 * it needs no scopes for public repositories. Default: the GITHUB_TOKEN environment variable.
	 */
	token?: string | null;
	/** Default https://api.github.com; tests point it at a local server. */
	apiBase?: string;
}

export interface GithubRepo {
	owner: string;
	repo: string;
}

/** First path segments on github.com that aren't users or organizations. */
const RESERVED = new Set([
	'about',
	'apps',
	'collections',
	'codespaces',
	'customer-stories',
	'dashboard',
	'enterprise',
	'events',
	'explore',
	'features',
	'issues',
	'join',
	'login',
	'marketplace',
	'new',
	'notifications',
	'orgs',
	'organizations',
	'pricing',
	'pulls',
	'readme',
	'search',
	'security',
	'settings',
	'site',
	'sponsors',
	'stars',
	'team',
	'topics',
	'trending',
	'users'
]);
const OWNER = /^[a-z\d](?:[a-z\d-]{0,38})$/i;
const REPO = /^[\w.-]{1,100}$/;

/**
 * The repository an address names: any github.com URL inside a repository (the repo, its
 * releases, a file), or, with `shorthand`, plain `owner/repo`. Undefined for anything else.
 */
export function githubRepoOf(
	input: string,
	{ shorthand = false }: { shorthand?: boolean } = {}
): GithubRepo | undefined {
	const text = input.trim();
	let path: string;
	if (shorthand && /^[^/\s:]+\/[^/\s:]+\/?$/.test(text) && !/^[^/]*\./.test(text)) {
		path = text;
	} else {
		let url: URL;
		try {
			url = new URL(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`);
		} catch {
			return undefined;
		}
		if (!/^(www\.)?github\.com$/i.test(url.hostname)) return undefined;
		if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
		path = url.pathname;
	}
	const [owner, rawRepo] = path.split('/').filter(Boolean);
	const repo = rawRepo?.replace(/\.git$/i, '');
	if (!owner || !repo || RESERVED.has(owner.toLowerCase())) return undefined;
	if (!OWNER.test(owner) || !REPO.test(repo) || repo === '.' || repo === '..') return undefined;
	return { owner, repo };
}

/**
 * The source URL of a repository: its page, in lower case. GitHub ignores case, so two ways
 * of writing a repository are one source.
 */
export function githubSourceUrl({ owner, repo }: GithubRepo): string {
	return `https://github.com/${owner.toLowerCase()}/${repo.toLowerCase()}`;
}

/** Whether a source URL is a repository page as githubSourceUrl() writes it. */
export function isGithubSourceUrl(url: string): boolean {
	const repo = githubRepoOf(url);
	return Boolean(repo && githubSourceUrl(repo) === url);
}

/** Releases asked for per fetch; the newest published one is kept. */
const RELEASES_PER_FETCH = 10;
/** A busy repository's releases with their notes can be large, but not this large. */
const MAX_RELEASES_BYTES = 5 * 1024 * 1024;

interface ApiRelease {
	id?: number;
	html_url?: string;
	tag_name?: string;
	name?: string | null;
	body?: string | null;
	body_html?: string | null;
	draft?: boolean;
	prerelease?: boolean;
	published_at?: string | null;
	created_at?: string | null;
	author?: { login?: string } | null;
}

/**
 * Fetches a repository's releases from the GitHub API, as items: published ones, without
 * pre-releases unless `config.prereleases` is true, newest first. The notes come rendered as
 * HTML (`body_html`). Throws FeedFetchError; a repository that doesn't exist is HTTP 404.
 */
export async function fetchGithubReleases(
	source: { url: string; config: Record<string, unknown>; etag?: string | null },
	options: FetchFeedOptions & { github?: GithubOptions } = {}
): Promise<FeedResult> {
	const repo = githubRepoOf(source.url);
	if (!repo) throw new FeedFetchError('not_feed', 'That isn’t a GitHub repository');
	const base = (options.github?.apiBase ?? 'https://api.github.com').replace(/\/$/, '');
	const token =
		options.github?.token === undefined ? process.env.GITHUB_TOKEN : options.github.token;
	const apiUrl = `${base}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/releases?per_page=${RELEASES_PER_FETCH}`;
	const document = await fetchThroughPool(apiUrl, {
		...options,
		// The API's ETag changes with the token, so Last-Modified isn't worth sending too.
		etag: source.etag ?? undefined,
		lastModified: undefined,
		maxBytes: MAX_RELEASES_BYTES,
		headers: {
			accept: 'application/vnd.github.html+json',
			'x-github-api-version': '2022-11-28',
			...(token ? { authorization: `Bearer ${token}` } : {})
		}
	});
	// A renamed repository redirects to an API address; the source keeps its own URL.
	if (document.status === 'not_modified') return { status: 'not_modified', finalUrl: source.url };

	let releases: ApiRelease[];
	try {
		const parsed: unknown = JSON.parse(document.body);
		if (!Array.isArray(parsed)) throw new Error('not a list');
		releases = parsed as ApiRelease[];
	} catch (error) {
		throw new FeedFetchError('parse', 'GitHub’s answer can’t be read', { cause: error });
	}

	const prereleases = source.config.prereleases === true;
	const published = releases.filter((r) => !r.draft && (prereleases || !r.prerelease));
	// The repository's own spelling ("SvelteJS/Kit" is sveltejs/kit), from a release link.
	const named = releases
		.map((r) => (r.html_url ? githubRepoOf(r.html_url) : undefined))
		.find(Boolean);
	const { owner, repo: name } = named ?? repo;
	const siteUrl = `https://github.com/${owner}/${name}`;

	const entries: RawEntry[] = published.map((release) => ({
		guid: release.id !== undefined ? `github-release:${release.id}` : release.html_url,
		link: release.html_url,
		title: releaseTitle(name, release),
		titleIsHtml: false,
		author: release.author?.login,
		content: release.body_html || (release.body ? textToHtml(release.body) : undefined),
		published: release.published_at ?? release.created_at ?? undefined,
		media: []
	}));
	const fetchedAt = options.now?.() ?? new Date();
	return {
		status: 'ok',
		feed: {
			format: 'github',
			title: `${owner}/${name}`,
			siteUrl,
			items: normalizeEntries(entries, siteUrl, fetchedAt)
		},
		finalUrl: source.url,
		etag: document.etag
	};
}

/** "svelte 5.1.0"; a release name that already says which project ("@sveltejs/kit@2.5.0") stays. */
function releaseTitle(repo: string, release: ApiRelease): string {
	const label = release.name?.trim() || release.tag_name?.trim() || 'New release';
	return label.toLowerCase().includes(repo.toLowerCase()) ? label : `${repo} ${label}`;
}

/**
 * Only the latest release keeps a card: older releases of the source leave every subscriber's
 * stream, and the AI pipeline, unless the subscriber starred them. The item rows stay, so the
 * posting history (scheduler) and starred items are unchanged. Returns the cards removed.
 */
export function retireOlderReleases(db: Db, sourceId: string): number {
	return db.transaction((tx) => {
		const latest = tx
			.select({ id: items.id })
			.from(items)
			.where(eq(items.sourceId, sourceId))
			.orderBy(desc(items.publishedAt), desc(items.createdAt))
			.get();
		if (!latest) return 0;
		const older = tx
			.select({ id: items.id })
			.from(items)
			.where(and(eq(items.sourceId, sourceId), ne(items.id, latest.id)));
		const removed = tx
			.delete(userItems)
			.where(and(isNull(userItems.starredAt), inArray(userItems.itemId, older)))
			.run().changes;
		if (!removed) return 0;
		// Pipeline work for a card nobody has any more goes too, so no paid stage runs for it.
		for (const table of [itemPipelineSteps, itemPipeline]) {
			tx.run(sql`delete from ${table} where ${table.itemId} in (
				select ${items.id} from ${items} where ${items.sourceId} = ${sourceId} and ${items.id} != ${latest.id})
				and not exists (select 1 from ${userItems} where ${userItems.userId} = ${table.userId} and ${userItems.itemId} = ${table.itemId})`);
		}
		return removed;
	}, IMMEDIATE);
}
