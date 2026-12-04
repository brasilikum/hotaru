// The repo's docs/ folder is the one source of the docs at /docs. This module reads it as it is
// (no frontmatter, the title is the first "# " heading), rewrites links for the site, and builds
// the sidebar. Plain JS, so astro.config.mjs can build the sidebar from it.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GITHUB_BRANCH, GITHUB_URL } from './links.mjs';
import { assertNothingPrivate } from './private-guard.mjs';

export const DOCS_ROOT = fileURLToPath(new URL('../../../../docs/', import.meta.url));

/** Sidebar groups, by file. Published pages missing here land in "More". */
const GROUPS = [
	['Start', ['accounts.md', 'costs.md', 'cli.md', 'tui.md', 'extension.md', 'agents.md', 'api.md']],
	[
		'Self-hosting',
		['self-hosting.md', 'deployment.md', 'auth.md', 'email.md', 'backups.md', 'import-export.md']
	],
	[
		'Reading',
		[
			'stream.md',
			'views.md',
			'search.md',
			'stories.md',
			'topics.md',
			'tags.md',
			'labels.md',
			'stats.md',
			'notifications.md'
		]
	],
	[
		'Scores and ranking',
		[
			'scores.md',
			'checks.md',
			'ranking.md',
			'gate.md',
			'summaries.md',
			'research.md',
			'feedback.md',
			'keywords.md',
			'filters.md',
			'rules.md',
			'dedupe.md'
		]
	],
	['Agent', ['chat.md', 'agent-tools.md']],
	[
		'Sources',
		[
			'sources.md',
			'source-types.md',
			'feeds.md',
			'youtube.md',
			'images.md',
			'extraction.md',
			'scheduler.md',
			'pipeline.md'
		]
	],
	['Integrations', ['raindrop.md', 'forwarding.md']],
	[
		'Architecture',
		[
			'architecture/overview.md',
			'architecture/conventions.md',
			'architecture/data-model.md',
			'architecture/decisions/README.md'
		]
	]
];

/** The page's id, which is also its URL under the site root: docs/scores, docs/architecture/… */
export function idFor(rel) {
	const bare = rel
		.replace(/\.md$/, '')
		.replace(/(^|\/)README$/, '')
		.replace(/\/$/, '');
	return `docs/${bare.toLowerCase()}`.replace(/\/$/, '');
}

function walk(dir, prefix = '') {
	const out = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const rel = prefix + entry.name;
		if (entry.isDirectory()) {
			out.push(...walk(path.join(dir, entry.name), `${rel}/`));
		} else if (entry.name.endsWith('.md')) {
			out.push(rel);
		}
	}
	return out.sort();
}

/**
 * Every published doc with its title and body (without the title).
 * @returns {{ rel: string, id: string, title: string, body: string }[]}
 */
export function readDocs() {
	const docs = walk(DOCS_ROOT).map((rel) => {
		const text = readFileSync(path.join(DOCS_ROOT, rel), 'utf8');
		const match = text.match(/^#\s+(.+)\s*$/m);
		const title = match ? match[1].trim() : rel.replace(/\.md$/, '');
		const body = match ? text.replace(match[0], '').replace(/^\s+/, '') : text;
		return { rel, id: idFor(rel), title, body, text };
	});
	assertNothingPrivate(
		'docs',
		docs.map((doc) => [doc.rel, doc.text])
	);
	return docs.map(({ rel, id, title, body }) => ({ rel, id, title, body }));
}

/**
 * Rewrites the relative links of one doc: other docs become site URLs when published, and
 * GitHub links otherwise; links into the code become GitHub links.
 */
export function rewriteLinks(body, rel, publishedRels) {
	return body.replace(
		/\]\((<[^>]+>|(?:[^()\s]|\([^()\s]*\))+)(\s+"[^"]*")?\)/g,
		(all, rawTarget, title = '') => {
			const target = rawTarget.replace(/^<|>$/g, '');
			if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#') || target.startsWith('/')) {
				return all;
			}
			const [pathPart, hash = ''] = target.split(/#(.*)/s);
			const anchor = hash ? `#${hash}` : '';
			const resolved = path.posix.normalize(
				path.posix.join('docs', path.posix.dirname(rel), pathPart)
			);
			let url;
			if (resolved.startsWith('docs/') && resolved.endsWith('.md')) {
				const docRel = resolved.slice('docs/'.length);
				url = publishedRels.has(docRel)
					? `/${idFor(docRel)}/${anchor}`
					: `${GITHUB_URL}/blob/${GITHUB_BRANCH}/${resolved}${anchor}`;
			} else {
				url = `${GITHUB_URL}/blob/${GITHUB_BRANCH}/${resolved}${anchor}`;
			}
			return `](<${url}>${title})`;
		}
	);
}

/** Starlight's sidebar, built from the published pages only. */
export function sidebar() {
	const published = new Set(readDocs().map((doc) => doc.rel));
	const listed = new Set();
	const groups = [{ label: 'Overview', slug: 'docs' }];
	for (const [label, files] of GROUPS) {
		const items = files
			.filter((file) => published.has(file))
			.map((file) => {
				listed.add(file);
				return { slug: idFor(file) };
			});
		if (items.length) groups.push({ label, items });
	}
	// The decision records join their index under Architecture.
	const architecture = groups.find((group) => group.label === 'Architecture');
	for (const file of [...published].sort()) {
		if (architecture && !listed.has(file) && file.startsWith('architecture/')) {
			listed.add(file);
			architecture.items.push({ slug: idFor(file) });
		}
	}
	const rest = [...published].filter((file) => !listed.has(file));
	if (rest.length) {
		groups.push({
			label: 'More',
			collapsed: true,
			items: rest.map((file) => ({ slug: idFor(file) }))
		});
	}
	return groups;
}
