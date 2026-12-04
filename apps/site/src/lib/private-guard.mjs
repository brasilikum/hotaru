// An optional guard against publishing private names. Off by default, so the repository holds no
// personal value. Set SITE_PRIVATE_PATTERN to a case-insensitive regular expression (your own host
// names, say) and the build fails when a published doc or changelog subject matches it.

/** @returns {RegExp | null} */
function privatePattern() {
	const source = process.env['SITE_PRIVATE_PATTERN']?.trim();
	return source ? new RegExp(source, 'i') : null;
}

/**
 * Throws when SITE_PRIVATE_PATTERN is set and any of the texts matches it.
 * @param {string} kind what is checked, for the error message
 * @param {[name: string, text: string][]} items
 */
export function assertNothingPrivate(kind, items) {
	const pattern = privatePattern();
	if (!pattern) return;
	const hits = items.filter(([, text]) => pattern.test(text)).map(([name]) => name);
	if (hits.length) {
		throw new Error(`SITE_PRIVATE_PATTERN matches ${hits.length} ${kind}: ${hits.join(', ')}`);
	}
}
