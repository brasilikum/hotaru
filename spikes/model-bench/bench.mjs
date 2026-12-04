// Usage: node bench.mjs <items.json> <out.jsonl> <keyfile> <model,model,...>
import { readFileSync, writeFileSync } from "node:fs";
const [itemsPath, outPath, keyFile, modelList, reasoningMode] = process.argv.slice(2);
const REASONING_OFF = reasoningMode === "off";
const items = JSON.parse(readFileSync(itemsPath, "utf8"));
const KEY = readFileSync(keyFile, "utf8").trim();
const MODELS = modelList.split(",").filter(Boolean);
const MAX_CHARS = 6000;

const SUMMARY_SYSTEM =
	"You summarize news items for a personal news reader. Write 2 sentences, at most 45 words, in English, even if the item is in another language. Be concrete: who did what, and why it matters. No preamble, no markdown. If there is no content, summarize from the title and say the content was missing.";
const SCORE_SYSTEM = `You rate news items for a personal news reader. Return JSON only.
- signal (0-100): actionable and valuable; something the reader can act on or that changes what they should do.
- facts (0-100): verifiable, true information, even if not actionable.
- hype (0-100): overhyped, marketing, clickbait, outrage or advertising.
The three scores are independent, they do not need to sum to 100.
- topics: exactly 3 short lowercase topic tags.
- reason: one short sentence explaining the scores.`;
const SCORE_SCHEMA = {
	type: "json_schema",
	json_schema: {
		name: "item_score",
		strict: true,
		schema: {
			type: "object",
			additionalProperties: false,
			required: ["signal", "facts", "hype", "topics", "reason"],
			properties: {
				signal: { type: "integer", minimum: 0, maximum: 100 },
				facts: { type: "integer", minimum: 0, maximum: 100 },
				hype: { type: "integer", minimum: 0, maximum: 100 },
				topics: { type: "array", items: { type: "string" }, minItems: 3, maxItems: 3 },
				reason: { type: "string" },
			},
		},
	},
};

const itemText = (i, chars) => `Source: ${i.source}\nTitle: ${i.title}\n\n${i.content.slice(0, chars) || "(no content)"}`;

async function call(model, task, item) {
	const body =
		task === "summary"
			? { model, messages: [{ role: "system", content: SUMMARY_SYSTEM }, { role: "user", content: itemText(item, MAX_CHARS) }], max_tokens: 400 }
			: { model, messages: [{ role: "system", content: SCORE_SYSTEM }, { role: "user", content: itemText(item, 1500) }], response_format: SCORE_SCHEMA, max_tokens: 600 };
	body.reasoning = REASONING_OFF ? { enabled: false } : { effort: "low", exclude: true };
	const started = Date.now();
	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
				method: "POST",
				signal: AbortSignal.timeout(90000),
				headers: {
					authorization: `Bearer ${KEY}`,
					"content-type": "application/json",
					"HTTP-Referer": "https://github.com/kogakure/hotaru",
					"X-Title": "hotaru-model-bench",
				},
				body: JSON.stringify(body),
			});
			const json = await res.json();
			if (res.status === 429 || res.status >= 500) {
				await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
				continue;
			}
			if (!res.ok) return { model, task, id: item.id, error: `${res.status} ${json.error?.message ?? ""}`.slice(0, 200), ms: Date.now() - started };
			const text = json.choices?.[0]?.message?.content ?? "";
			let valid = true;
			if (task === "score") {
				try {
					const parsed = JSON.parse(text);
					valid = ["signal", "facts", "hype"].every((k) => Number.isInteger(parsed[k])) && Array.isArray(parsed.topics);
				} catch {
					valid = false;
				}
			}
			const u = json.usage ?? {};
			return {
				model, task, id: item.id, servedBy: json.provider, ms: Date.now() - started,
				in: u.prompt_tokens, out: u.completion_tokens,
				reasoning: u.completion_tokens_details?.reasoning_tokens ?? 0,
				cached: u.prompt_tokens_details?.cached_tokens ?? 0,
				cost: u.cost, valid: valid && text.trim().length > 0, text: text.slice(0, 1200),
			};
		} catch (e) {
			if (attempt === 2) return { model, task, id: item.id, error: String(e.message).slice(0, 200), ms: Date.now() - started };
		}
	}
	return { model, task, id: item.id, error: "retries exhausted", ms: Date.now() - started };
}

const jobs = MODELS.flatMap((m) => items.flatMap((i) => [[m, "summary", i], [m, "score", i]]));
const results = [];
let next = 0;
await Promise.all(
	Array.from({ length: 16 }, async () => {
		while (next < jobs.length) {
			const job = jobs[next++];
			results.push(await call(...job));
			if (results.length % 200 === 0) console.error(`${results.length}/${jobs.length}`);
		}
	}),
);
writeFileSync(outPath, `${results.map((r) => JSON.stringify(r)).join("\n")}\n`);
console.error("done");
