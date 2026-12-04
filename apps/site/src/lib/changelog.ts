// The changelog, read from the repository's CHANGELOG.md at build time (Keep a Changelog format).
// The file is part of the Docker build context, so the page is the same with or without git.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { assertNothingPrivate } from './private-guard.mjs';

export type Group = { title: string; items: string[] };
export type Release = {
	version: string;
	/** ISO date (YYYY-MM-DD) once released. */
	date?: string;
	/** Link from the reference definitions at the end of the file, for released versions. */
	url?: string;
	/** Paragraphs between the version heading and its first group, as HTML. */
	intro: string[];
	/** Items as HTML. */
	groups: Group[];
};

/** `astro build` runs in apps/site, so the repository root is two levels up. */
export const CHANGELOG_PATH = path.resolve(process.cwd(), '../../CHANGELOG.md');

const escapeHtml = (text: string) =>
	text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const SAFE_HREF = /^(https?:\/\/|\/|#)/;

/** The inline Markdown a changelog uses: `code`, **bold**, *emphasis* and [links](url). */
export function inline(markdown: string): string {
	const codes: string[] = [];
	let html = escapeHtml(markdown).replace(/`([^`]+)`/g, (_, code: string) => {
		codes.push(`<code>${code}</code>`);
		return `\uE000${codes.length - 1}\uE000`;
	});
	html = html
		.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (whole, text: string, href: string) =>
			SAFE_HREF.test(href) ? `<a href="${href}">${text}</a>` : whole
		)
		.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
		.replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\w)/g, '$1<em>$2</em>');
	return html.replace(/\uE000(\d+)\uE000/g, (_, index: string) => codes[Number(index)]);
}

/** Parses Keep a Changelog Markdown. Versions without any entry (an empty Unreleased) are left out. */
export function parseChangelog(markdown: string): Release[] {
	const releases: Release[] = [];
	const links = new Map<string, string>();
	let release: Release | undefined;
	let group: Group | undefined;
	let paragraph: string[] = [];

	const flushParagraph = () => {
		if (release && paragraph.length) release.intro.push(inline(paragraph.join(' ')));
		paragraph = [];
	};

	for (const raw of markdown.split('\n')) {
		const line = raw.trimEnd();
		const definition = line.match(/^\[([^\]]+)\]:\s*(\S+)$/);
		if (definition) {
			links.set(definition[1], definition[2]);
			continue;
		}
		const version = line.match(/^##\s+\[?([^\]\s]+)\]?(?:\s+-\s+(.+))?$/);
		if (version) {
			flushParagraph();
			const date = version[2]?.trim();
			release = {
				version: version[1],
				date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined,
				intro: [],
				groups: []
			};
			group = undefined;
			releases.push(release);
			continue;
		}
		if (!release) continue;
		const heading = line.match(/^###\s+(.+)$/);
		if (heading) {
			flushParagraph();
			group = { title: heading[1].trim(), items: [] };
			release.groups.push(group);
			continue;
		}
		const item = line.match(/^[-*]\s+(.+)$/);
		if (item && group) {
			group.items.push(item[1]);
			continue;
		}
		if (/^\s+\S/.test(line) && group?.items.length) {
			group.items[group.items.length - 1] += ` ${line.trim()}`;
			continue;
		}
		if (line.trim() === '') {
			flushParagraph();
			continue;
		}
		if (!group) paragraph.push(line.trim());
	}
	flushParagraph();

	return releases
		.map((entry) => ({
			...entry,
			url: entry.date ? links.get(entry.version) : undefined,
			groups: entry.groups
				.map((g) => ({ ...g, items: g.items.map(inline) }))
				.filter((g) => g.items.length)
		}))
		.filter((entry) => entry.groups.length);
}

export function readChangelog(file = CHANGELOG_PATH): Release[] {
	if (!existsSync(file)) {
		throw new Error(`${file} is missing: the changelog page is built from it`);
	}
	const releases = parseChangelog(readFileSync(file, 'utf8'));
	if (!releases.length) throw new Error(`${file} has no release with entries`);
	assertNothingPrivate(
		'changelog entries',
		releases.flatMap((release) => [
			...release.intro.map((text): [string, string] => [release.version, text]),
			...release.groups.flatMap((g) =>
				g.items.map((text): [string, string] => [`${release.version} ${g.title}`, text])
			)
		])
	);
	return releases;
}
