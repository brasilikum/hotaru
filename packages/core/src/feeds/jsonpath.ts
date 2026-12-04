// A small, safe subset of JSONPath (RFC 9535) for mapping JSON APIs to items (SI-557). No
// filters, no scripts, no recursive descent: only what picks fields out of a response.
//
//   $                 the value itself
//   $.data.items      children by name (the leading `$.` may be left out: data.items)
//   $['odd key']      a name in brackets, for keys with spaces or dots
//   $.items[0]        an array element; negative counts from the end: [-1] is the last
//   $.items[*]        every element (or every value of an object); `.*` is the same

export type JsonPathSegment =
	{ kind: 'name'; name: string } | { kind: 'index'; index: number } | { kind: 'wildcard' };

/** A path that isn't in the supported subset. The message says what's wrong, for people. */
export class JsonPathError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'JsonPathError';
	}
}

const NAME = /^[A-Za-z_$À-￿][\w$\-À-￿]*/;

/** Parses a path into its segments. Throws JsonPathError. */
export function parseJsonPath(path: string): JsonPathSegment[] {
	let rest = path.trim();
	if (!rest) throw new JsonPathError('The path is empty.');
	if (rest.startsWith('$')) rest = rest.slice(1);
	else rest = `.${rest}`;

	const segments: JsonPathSegment[] = [];
	while (rest) {
		if (rest.startsWith('..')) {
			throw new JsonPathError(`“${path}”: recursive descent (..) isn’t supported.`);
		}
		if (rest.startsWith('.')) {
			rest = rest.slice(1);
			if (rest.startsWith('*')) {
				segments.push({ kind: 'wildcard' });
				rest = rest.slice(1);
				continue;
			}
			const name = NAME.exec(rest)?.[0];
			if (!name) throw new JsonPathError(`“${path}”: expected a name after the dot.`);
			segments.push({ kind: 'name', name });
			rest = rest.slice(name.length);
			continue;
		}
		if (rest.startsWith('[')) {
			const close = closingBracket(rest, path);
			const inner = rest.slice(1, close).trim();
			rest = rest.slice(close + 1);
			if (inner === '*') segments.push({ kind: 'wildcard' });
			else if (/^-?\d+$/.test(inner)) segments.push({ kind: 'index', index: Number(inner) });
			else if (/^(['"]).*\1$/s.test(inner)) segments.push({ kind: 'name', name: unquote(inner) });
			else
				throw new JsonPathError(
					`“${path}”: [${inner}] isn’t supported. Use a quoted name, a number or *.`
				);
			continue;
		}
		throw new JsonPathError(`“${path}”: unexpected “${rest[0]}”.`);
	}
	return segments;
}

/** Where the bracket that `text` starts with closes, skipping brackets inside quotes. */
function closingBracket(text: string, path: string): number {
	let quote: string | undefined;
	for (let i = 1; i < text.length; i++) {
		const char = text[i];
		if (quote) {
			if (char === '\\') i++;
			else if (char === quote) quote = undefined;
		} else if (char === '"' || char === "'") quote = char;
		else if (char === ']') return i;
	}
	throw new JsonPathError(`“${path}”: a bracket isn’t closed.`);
}

function unquote(quoted: string): string {
	return quoted.slice(1, -1).replace(/\\(.)/g, '$1');
}

/** Every value the path selects in `value`, in document order. Missing parts select nothing. */
export function queryJsonPath(value: unknown, path: string | JsonPathSegment[]): unknown[] {
	const segments = typeof path === 'string' ? parseJsonPath(path) : path;
	let current: unknown[] = [value];
	for (const segment of segments) {
		const next: unknown[] = [];
		for (const node of current) {
			if (segment.kind === 'name') {
				if (isObject(node) && Object.hasOwn(node, segment.name)) next.push(node[segment.name]);
			} else if (segment.kind === 'index') {
				if (Array.isArray(node)) {
					const at = segment.index < 0 ? node.length + segment.index : segment.index;
					if (at >= 0 && at < node.length) next.push(node[at]);
				}
			} else if (Array.isArray(node)) next.push(...node);
			else if (isObject(node)) next.push(...Object.values(node));
		}
		current = next;
	}
	return current;
}

/** The first value the path selects, or undefined. */
export function firstJsonPath(value: unknown, path: string | JsonPathSegment[]): unknown {
	return queryJsonPath(value, path)[0];
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
