// Writes .br and .gz next to every text file in dist, so Caddy serves them without compressing
// on each request (Caddy cannot brotli on the fly).
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const TEXT = /\.(html|css|js|mjs|json|xml|svg|txt|map|webmanifest)$/;

function walk(dir) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) walk(path);
		else if (TEXT.test(entry.name)) {
			const data = readFileSync(path);
			if (data.length < 512) continue;
			writeFileSync(
				`${path}.br`,
				brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } })
			);
			writeFileSync(`${path}.gz`, gzipSync(data, { level: 9 }));
		}
	}
}

walk(process.argv[2]);
