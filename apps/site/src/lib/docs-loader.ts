import type { Loader } from 'astro/loaders';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { DOCS_ROOT, readDocs, rewriteLinks } from './docs-source.mjs';

const INDEX_BODY = `Hotaru is a self-hosted feed reader. It reads every source you follow, scores each item for Signal, Facts and Hype, and keeps only the true lights in your stream.

These pages come straight from the \`docs/\` folder of the repository. Pick a topic in the sidebar, or start with [Scores](/docs/scores/), [Checks](/docs/checks/), [Ranking](/docs/ranking/) and [Agent chat](/docs/chat/).

## Run your own

Hotaru is one Docker container with SQLite on a volume, and you bring your own model key. The [self-hosting guide](/docs/self-hosting/) sets it up step by step; the code is in the [repository](GITHUB).
`;

/**
 * Loads docs/ for Starlight without changing the files: the first heading becomes the title,
 * and links are rewritten for the site.
 */
export function hotaruDocsLoader(githubUrl: string): Loader {
	return {
		name: 'hotaru-docs',
		async load({ store, parseData, renderMarkdown, generateDigest }) {
			const docs = readDocs();
			const publishedRels = new Set(docs.map((doc) => doc.rel));

			store.clear();
			const index = INDEX_BODY.replace('(GITHUB)', `(${githubUrl})`);
			const entries = [
				{ id: 'docs', title: 'Hotaru docs', body: index, file: path.join(DOCS_ROOT, 'index.md') },
				...docs.map((doc) => ({
					id: doc.id,
					title: doc.title,
					body: rewriteLinks(doc.body, doc.rel, publishedRels),
					file: path.join(DOCS_ROOT, doc.rel)
				}))
			];
			for (const entry of entries) {
				const data = await parseData({ id: entry.id, data: { title: entry.title } });
				const rendered = await renderMarkdown(entry.body, { fileURL: pathToFileURL(entry.file) });
				store.set({
					id: entry.id,
					data,
					body: entry.body,
					rendered,
					digest: generateDigest(entry.body)
				});
			}
		}
	};
}
