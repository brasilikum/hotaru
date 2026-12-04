// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import { sidebar } from './src/lib/docs-source.mjs';
import { GITHUB_URL, SITE_URL } from './src/lib/links.mjs';

export default defineConfig({
	site: SITE_URL,
	integrations: [
		starlight({
			title: 'Hotaru docs',
			logo: { src: './src/assets/mark.svg' },
			favicon: '/icons/icon-192.png',
			components: { Head: './src/components/starlight/Head.astro' },
			social: [{ icon: 'github', label: 'GitHub', href: GITHUB_URL }],
			sidebar: sidebar(),
			customCss: [
				'@fontsource-variable/onest',
				'@fontsource-variable/jetbrains-mono',
				'./src/styles/docs.css'
			]
		})
	]
});
