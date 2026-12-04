import { defineCollection } from 'astro:content';
import { docsSchema } from '@astrojs/starlight/schema';
import { hotaruDocsLoader } from './lib/docs-loader';
import { GITHUB_URL } from './lib/links.mjs';

export const collections = {
	docs: defineCollection({ loader: hotaruDocsLoader(GITHUB_URL), schema: docsSchema() })
};
