// Usage: node bench.mjs <sample-items.json> <story-candidates.json> <jev-labels.json> <keyfile> <out.jsonl> [triage]
// Runs the jev commands (reference and Hotaru variants) and GPT-6 Luna with the same questions,
// on the SI-514 sample items and the hand-labelled story pairs. The key is read from a file.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [itemsPath, pairsPath, labelsPath, keyFile, outPath] = process.argv.slice(2);
const items = JSON.parse(readFileSync(itemsPath, "utf8"));
const candidates = JSON.parse(readFileSync(pairsPath, "utf8")).pairs;
const labels = JSON.parse(readFileSync(labelsPath, "utf8"));
const KEY = readFileSync(keyFile, "utf8").trim();
const HERE = dirname(fileURLToPath(import.meta.url));
const HEADERS = {
	authorization: `Bearer ${KEY}`,
	"content-type": "application/json",
	"HTTP-Referer": "https://github.com/kogakure/hotaru",
	"X-Title": "hotaru-jev-bench",
};

// Inoreader folders that name a topic. Format folders (YouTube, Blogs, Favorites, …) are left out.
const FORMAT = new Set(["Favorites", "Video", "YouTube", "Podcasts", "Substack", "Blogs", "Reddit", "Personal"]);
const clean = (folder) => folder.replace(/[^\p{L}\p{N}& ]/gu, "").trim();
const TOPICS = ["Politics", "Art & Design", "Tech", "Humor", "Productivity", "Music", "Education", "Development", "Reading & Writing", "Entertainment", "Medical Industrial Complex", "Architecture", "Cartoon", "Japan", "Fitness & Health", "3D", "AI & Robotics", "Minimalism", "Lifestyle", "Food", "Travel", "Finance", "Philosophy", "Plants & Garden"];
const slug = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
const TOPIC_CHOICES = Object.fromEntries([...TOPICS.map((t) => [slug(t), t]), ["none", "None of the topics"]]);
const COMMON = {
	topic_keywords: TOPICS.map((term) => ({ term, weight: 1 })),
	topic_choices: TOPIC_CHOICES,
	reader_interests: TOPICS,
	taste_examples: [],
	section_keywords: { hype: [], facts: [], signal: [] },
	findings: [],
};

// Template rendering, as in the reference repo's command.ts: "{{var}}" alone keeps the JSON value.
const WHOLE = /^\{\{\s*([\w.]+)\s*\}\}$/;
const PART = /\{\{\s*([\w.]+)\s*\}\}/g;
function fill(value, vars) {
	if (typeof value === "string") {
		const whole = value.match(WHOLE);
		if (whole) {
			if (vars[whole[1]] === undefined) throw new Error(`missing var ${whole[1]}`);
			return vars[whole[1]];
		}
		return value.replace(PART, (_, k) => {
			if (vars[k] === undefined) throw new Error(`missing var ${k}`);
			return typeof vars[k] === "string" ? vars[k] : JSON.stringify(vars[k]);
		});
	}
	if (Array.isArray(value)) return value.map((v) => fill(v, vars));
	if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, vars)]));
	return value;
}
const load = (variant, name) => JSON.parse(readFileSync(join(HERE, "commands", variant, name, "command.json"), "utf8"));

async function post(url, body) {
	const started = Date.now();
	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			const res = await fetch(url, { method: "POST", headers: HEADERS, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
			const text = await res.text();
			if ((res.status === 429 || res.status >= 500) && attempt < 2) {
				await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
				continue;
			}
			if (!res.ok) return { error: `${res.status} ${text.slice(0, 200)}`, ms: Date.now() - started };
			return { json: JSON.parse(text), ms: Date.now() - started, attempts: attempt + 1 };
		} catch (e) {
			if (attempt === 2) return { error: String(e.message).slice(0, 200), ms: Date.now() - started };
		}
	}
}

async function jev(variant, name, vars, meta) {
	const cmd = load(variant, name);
	const r = await post("https://openrouter.ai/api/alpha/decisions", { model: cmd.model, state: fill(cmd.state, vars), questions: fill(cmd.questions, vars) });
	if (r.error) return { engine: "jev", variant, command: name, ...meta, error: r.error, ms: r.ms };
	const u = r.json.usage ?? {};
	return { engine: "jev", variant, command: name, ...meta, model: r.json.model, ms: r.ms, in: u.input_tokens, out: u.output_tokens, cost: u.cost, answers: r.json.answers };
}

// GPT-6 Luna with the same questions and criteria as the Hotaru jev variants.
const levels = (cmd, q) => cmd.questions[q].criteria.map((c, i) => `${i} = ${c}`).join("; ");
const HFS = load("hotaru", "hfs");
const WORTH = load("hotaru", "worth-attention");
const SAME = load("reference", "same-story");
const ITEM_SYSTEM = `You judge one news item for a reader whose interests are: ${TOPICS.join(", ")}. Return JSON only.
- worth (boolean): ${WORTH.questions.worth.instructions.replace(/`/g, "")} true = ${WORTH.questions.worth.criteria.true}. false = ${WORTH.questions.worth.criteria.false}.
- hype (integer level): ${HFS.questions.hype.instructions.replace(/ Use `section_keywords.*$/, "").replace(/`/g, "")} Levels: ${levels(HFS, "hype")}.
- facts (integer level): ${HFS.questions.facts.instructions.replace(/ Use `section_keywords.*$/, "").replace(/`/g, "")} Levels: ${levels(HFS, "facts")}.
- signal (integer level): How useful, valuable and specifically actionable is the item for this reader: something they can learn, use, do or decide because of it? Levels: ${levels(HFS, "signal")}.`;
const PAIR_SYSTEM = `You compare two news items. Return JSON only.
- same (boolean): ${SAME.questions.same.instructions} true = ${SAME.questions.same.criteria.true} false = ${SAME.questions.same.criteria.false}`;
const schema = (name, properties) => ({
	type: "json_schema",
	json_schema: { name, strict: true, schema: { type: "object", additionalProperties: false, required: Object.keys(properties), properties } },
});
const level = { type: "integer", minimum: 0, maximum: 3 };
const ITEM_SCHEMA = schema("item_judgement", { worth: { type: "boolean" }, hype: level, facts: level, signal: level });
const PAIR_SCHEMA = schema("same_story", { same: { type: "boolean" } });

async function luna(command, system, user, format, meta) {
	const r = await post("https://openrouter.ai/api/v1/chat/completions", {
		model: "openai/gpt-6-luna",
		messages: [{ role: "system", content: system }, { role: "user", content: user }],
		response_format: format,
		reasoning: { enabled: false },
		max_tokens: 200,
	});
	if (r.error) return { engine: "luna", command, ...meta, error: r.error, ms: r.ms };
	const u = r.json.usage ?? {};
	let answers = null;
	try {
		answers = JSON.parse(r.json.choices?.[0]?.message?.content ?? "");
	} catch {}
	return { engine: "luna", command, ...meta, model: r.json.model, ms: r.ms, in: u.prompt_tokens, out: u.completion_tokens, cost: u.cost, answers };
}

const jobs = [];
for (const item of items) {
	const vars = { ...COMMON, title: item.title, source: item.source, published_at: item.published || "unknown", excerpt: item.content.slice(0, 1200) };
	const hfsVars = { ...vars, excerpt: item.content.slice(0, 2400) };
	const meta = { id: item.id };
	jobs.push(() => jev("reference", "relevance", vars, meta));
	jobs.push(() => jev("reference", "worth-attention", vars, meta));
	jobs.push(() => jev("hotaru", "worth-attention", vars, meta));
	jobs.push(() => jev("reference", "hfs", hfsVars, meta));
	jobs.push(() => jev("hotaru", "hfs", hfsVars, meta));
	jobs.push(() => luna("item", ITEM_SYSTEM, `Source: ${item.source}\nTitle: ${item.title}\n\n${item.content.slice(0, 2400) || "(no content)"}`, ITEM_SCHEMA, meta));
}
for (const index of Object.keys(labels.pairs)) {
	const { a, b } = candidates[Number(index)];
	const meta = { pair: Number(index) };
	const vars = {
		candidate: { title: a.title, excerpt: a.excerpt.slice(0, 1200) },
		existing: { title: b.title, developments: [{ title: b.title, excerpt: b.excerpt.slice(0, 1200) }] },
	};
	jobs.push(() => jev("reference", "same-story", vars, meta));
	jobs.push(() => luna("same-story", PAIR_SYSTEM, `candidate: ${JSON.stringify(vars.candidate)}\n\nexisting: ${JSON.stringify(vars.existing)}`, PAIR_SCHEMA, meta));
}

// Optional 6th argument "triage": run only the combined one-call triage command (worth + H/F/S).
if (process.argv[7] === "triage") {
	jobs.length = 0;
	for (const item of items) {
		const vars = { ...COMMON, title: item.title, source: item.source, published_at: item.published || "unknown", excerpt: item.content.slice(0, 2400) };
		jobs.push(() => jev("hotaru", "triage", vars, { id: item.id }));
	}
}

const results = [];
let next = 0;
await Promise.all(
	Array.from({ length: 8 }, async () => {
		while (next < jobs.length) {
			const job = jobs[next++];
			results.push(await job());
			if (results.length % 100 === 0) console.error(`${results.length}/${jobs.length}`);
		}
	}),
);
writeFileSync(outPath, `${results.map((r) => JSON.stringify(r)).join("\n")}\n`);
console.error(`done, ${results.filter((r) => r.error).length} errors`);
