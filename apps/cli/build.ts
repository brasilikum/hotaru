/**
 * Builds the CLI (SI-559). `node build.ts` bundles it, the SDK, zod and pi-tui included, into
 * one file, dist/hotaru.js, with the license next to it. That bundle is all the npm package
 * `@kogakure/hotaru` ships (`files` in package.json), so it installs with no dependencies;
 * `prepack` runs this build. `--binary` also makes dist/hotaru, a single executable with Node
 * inside, for machines without Node.
 */
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const here = import.meta.dirname;
const dist = `${here}/dist`;
const binary = process.argv.includes('--binary');

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

await build({
	entryPoints: [`${here}/src/main.ts`],
	outfile: `${dist}/hotaru.js`,
	bundle: true,
	platform: 'node',
	format: 'esm',
	target: 'node22',
	minify: false,
	legalComments: 'none',
	logLevel: 'warning'
});

// The package's README is apps/cli/README.md, which npm always ships; the license is the repo's.
await copyFile(`${here}/../../LICENSE`, `${dist}/LICENSE`);
console.log('dist/hotaru.js, dist/LICENSE');

if (binary) {
	// A single executable runs a CommonJS script, so it gets its own bundle.
	await build({
		entryPoints: [`${here}/src/main.ts`],
		outfile: `${dist}/sea/hotaru.cjs`,
		bundle: true,
		platform: 'node',
		format: 'cjs',
		target: 'node22',
		// pi-tui finds its optional native helpers from import.meta.url, which CommonJS lacks.
		define: { 'import.meta.url': '__hotaruImportMetaUrl' },
		banner: {
			js: "const __hotaruImportMetaUrl = require('node:url').pathToFileURL(__filename).href;"
		},
		legalComments: 'none',
		logLevel: 'warning'
	});
	const config = `${dist}/sea/sea-config.json`;
	await writeFile(
		config,
		JSON.stringify({
			main: `${dist}/sea/hotaru.cjs`,
			output: `${dist}/hotaru${process.platform === 'win32' ? '.exe' : ''}`,
			disableExperimentalSEAWarning: true,
			useCodeCache: false
		})
	);
	execFileSync(process.execPath, ['--build-sea', config], { stdio: 'inherit' });
	if (process.platform === 'darwin') {
		// macOS refuses to run a changed binary until it's signed again (ad hoc is enough locally).
		execFileSync('codesign', ['--sign', '-', '--force', `${dist}/hotaru`], { stdio: 'inherit' });
	}
	await rm(`${dist}/sea`, { recursive: true });
	console.log(`dist/hotaru (${process.platform}-${process.arch})`);
}
