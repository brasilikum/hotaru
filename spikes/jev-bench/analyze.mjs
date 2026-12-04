// Usage: node analyze.mjs <results.jsonl> <jev-labels.json> <sample-items.json>
// Compares jev and GPT-6 Luna answers with the hand labels: cost, latency, gate, H/F/S, topic, same-story.
import { readFileSync } from "node:fs";
const [resultsPath, labelsPath, itemsPath] = process.argv.slice(2);
const results = readFileSync(resultsPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const labels = JSON.parse(readFileSync(labelsPath, "utf8"));
const items = new Map(JSON.parse(readFileSync(itemsPath, "utf8")).map((i) => [i.id, i]));

const pct = (x) => `${(x * 100).toFixed(0)} %`;
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const p90 = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length * 0.9)];
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const rank = (xs) => {
	const sorted = xs.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]);
	const r = new Array(xs.length);
	for (let i = 0; i < sorted.length; ) {
		let j = i;
		while (j + 1 < sorted.length && sorted[j + 1][0] === sorted[i][0]) j++;
		for (let k = i; k <= j; k++) r[sorted[k][1]] = (i + j) / 2;
		i = j + 1;
	}
	return r;
};
const pearson = (x, y) => {
	const mx = mean(x), my = mean(y);
	const num = x.reduce((s, xi, i) => s + (xi - mx) * (y[i] - my), 0);
	const den = Math.sqrt(x.reduce((s, xi) => s + (xi - mx) ** 2, 0) * y.reduce((s, yi) => s + (yi - my) ** 2, 0));
	return den ? num / den : 0;
};
const spearman = (x, y) => pearson(rank(x), rank(y));
const auc = (scores, truth) => {
	const pos = scores.filter((_, i) => truth[i]), neg = scores.filter((_, i) => !truth[i]);
	let wins = 0;
	for (const p of pos) for (const n of neg) wins += p > n ? 1 : p === n ? 0.5 : 0;
	return wins / (pos.length * neg.length);
};
const level = (answer) => (answer.score / (Object.keys(answer.legend).length - 1)) * 3; // 0..3 like the hand labels
const pick = (engine, command, variant) => results.filter((r) => r.engine === engine && r.command === command && (variant === undefined || r.variant === variant));

console.log("## Cost and latency\n");
console.log("| Engine | Command | Calls | Tokens in (median) | $ per 1,000 calls | Median latency | p90 latency |");
console.log("| --- | --- | --- | --- | --- | --- | --- |");
const groups = new Map();
for (const r of results) {
	const key = `${r.engine} | ${r.command}${r.variant ? ` (${r.variant})` : ""}`;
	groups.set(key, [...(groups.get(key) ?? []), r]);
}
for (const [key, rs] of groups) {
	console.log(`| ${key} | ${rs.length} | ${median(rs.map((r) => r.in))} | ${((mean(rs.map((r) => r.cost)) * 1000)).toFixed(3)} | ${(median(rs.map((r) => r.ms)) / 1000).toFixed(2)} s | ${(p90(rs.map((r) => r.ms)) / 1000).toFixed(2)} s |`);
}
console.log(`\nTotal spend: $${results.reduce((s, r) => s + (r.cost ?? 0), 0).toFixed(4)} for ${results.length} calls. jev models: ${[...new Set(pick("jev", "hfs").map((r) => r.model))].join(", ")}`);

console.log("\n## Gate: worth vs hand labels\n");
const labelled = [...items.keys()].filter((id) => labels.items[id][0] !== null);
const allTruth = labelled.map((id) => labels.items[id][0] === 1);
console.log(`${labelled.length} items with a sure label: ${allTruth.filter(Boolean).length} worth, ${allTruth.filter((t) => !t).length} filler.\n`);
console.log("| Engine | Threshold | Accuracy | Filler caught | Good items dropped | AUC |");
console.log("| --- | --- | --- | --- | --- | --- |");
const gateRow = (name, allProb, threshold) => {
	// Items without a valid answer (null) are left out of this row.
	const keep = allProb.map((p) => p !== null && p !== undefined);
	const prob = allProb.filter((_, i) => keep[i]);
	const truth = allTruth.filter((_, i) => keep[i]);
	if (prob.length < allProb.length) name += ` (${allProb.length - prob.length} invalid left out)`;
	const pass = prob.map((p) => p >= threshold);
	const acc = pass.filter((p, i) => p === truth[i]).length / truth.length;
	const caught = pass.filter((p, i) => !truth[i] && !p).length / truth.filter((t) => !t).length;
	const dropped = pass.filter((p, i) => truth[i] && !p).length;
	console.log(`| ${name} | ${threshold} | ${pct(acc)} | ${pct(caught)} | ${dropped} of ${truth.filter(Boolean).length} | ${auc(prob, truth).toFixed(2)} |`);
};
for (const variant of ["reference", "hotaru"]) {
	const by = new Map(pick("jev", "worth-attention", variant).map((r) => [r.id, r.answers.worth.noul]));
	const prob = labelled.map((id) => by.get(Number(id)));
	for (const t of [0.35, 0.5]) gateRow(`jev worth-attention (${variant})`, prob, t);
}
const triage = new Map(pick("jev", "triage").map((r) => [r.id, r.answers]));
if (triage.size) for (const t of [0.35, 0.5]) gateRow("jev triage, one call (hotaru)", labelled.map((id) => triage.get(Number(id)).worth.noul), t);
const lunaItem = new Map(pick("luna", "item").map((r) => [r.id, r.answers]));
gateRow("GPT-6 Luna", labelled.map((id) => { const a = lunaItem.get(Number(id)); return a ? (a.worth ? 1 : 0) : null; }), 0.5);
const rel = new Map(pick("jev", "relevance").map((r) => [r.id, level(r.answers.relevance) / 3]));
gateRow("jev relevance", labelled.map((id) => rel.get(Number(id))), 0.45);

console.log("\n## Hype / Facts / Signal vs hand labels (levels 0-3)\n");
console.log("| Engine | Hype ρ | Hype MAE | Facts ρ | Facts MAE | Signal ρ | Signal MAE |");
console.log("| --- | --- | --- | --- | --- | --- | --- |");
const allIds = [...items.keys()];
const hfsRow = (name, get) => {
	const ids = allIds.filter((id) => get(id, "hype") != null);
	if (ids.length < allIds.length) name += ` (${allIds.length - ids.length} invalid left out)`;
	const cells = ["hype", "facts", "signal"].map((dim, d) => {
		const human = ids.map((id) => labels.items[id][d + 1]);
		const model = ids.map((id) => get(id, dim));
		return `${spearman(human, model).toFixed(2)} | ${mean(model.map((m, i) => Math.abs(m - human[i]))).toFixed(2)}`;
	});
	console.log(`| ${name} | ${cells.join(" | ")} |`);
};
for (const variant of ["reference", "hotaru"]) {
	const by = new Map(pick("jev", "hfs", variant).map((r) => [r.id, r.answers]));
	hfsRow(`jev hfs (${variant})`, (id, dim) => level(by.get(id)[dim]));
}
if (triage.size) hfsRow("jev triage, one call (hotaru)", (id, dim) => level(triage.get(id)[dim]));
hfsRow("GPT-6 Luna (same levels)", (id, dim) => lunaItem.get(id)?.[dim]);
const old = (() => {
	try {
		const rs = readFileSync(resultsPath.replace(/jev\/[^/]+\.jsonl$/, "bench/results-luna-off.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
		return new Map(rs.filter((r) => r.task === "score" && r.valid).map((r) => [r.id, JSON.parse(r.text)]));
	} catch {
		return null;
	}
})();
if (old) hfsRow("GPT-6 Luna (SI-514 0-100 prompt, scaled)", (id, dim) => ((old.get(id)?.[dim] ?? 50) / 100) * 3);

console.log("\n## Topic: jev relevance.matched_topic vs the item's Inoreader topic folders\n");
const FORMAT = new Set(["Favorites", "Video", "YouTube", "Podcasts", "Substack", "Blogs", "Reddit", "Personal"]);
const clean = (f) => f.replace(/[^\p{L}\p{N}& ]/gu, "").trim();
let hit = 0, total = 0, none = 0;
for (const r of pick("jev", "relevance")) {
	const folders = items.get(r.id).folders.map(clean).filter((f) => !FORMAT.has(f));
	const choice = r.answers.matched_topic.choice;
	if (choice === "none") none++;
	if (!folders.length) continue;
	total++;
	if (folders.some((f) => f.toLowerCase().replace(/[^a-z0-9]+/g, "_") === choice)) hit++;
}
console.log(`Matched one of the item's topic folders: ${hit}/${total} (${pct(hit / total)}). "none" chosen ${none} times. Relevance level, median: ${median(pick("jev", "relevance").map((r) => level(r.answers.relevance))).toFixed(2)} of 4.`);

console.log("\n## Same story vs hand labels\n");
const pairIds = Object.keys(labels.pairs).filter((p) => labels.pairs[p] !== null).map(Number);
const pairTruth = pairIds.map((p) => labels.pairs[p] === 1);
console.log(`${pairIds.length} labelled pairs: ${pairTruth.filter(Boolean).length} same, ${pairTruth.filter((t) => !t).length} different.\n`);
console.log("| Engine | Threshold | Accuracy | Same found | False merges | AUC |");
console.log("| --- | --- | --- | --- | --- | --- |");
const sameRow = (name, prob, t) => {
	const yes = prob.map((p) => p >= t);
	console.log(`| ${name} | ${t} | ${pct(yes.filter((y, i) => y === pairTruth[i]).length / yes.length)} | ${yes.filter((y, i) => y && pairTruth[i]).length}/${pairTruth.filter(Boolean).length} | ${yes.filter((y, i) => y && !pairTruth[i]).length}/${pairTruth.filter((t) => !t).length} | ${auc(prob, pairTruth).toFixed(2)} |`);
};
const jevSame = new Map(pick("jev", "same-story").map((r) => [r.pair, r.answers]));
for (const t of [0.85, 0.5]) sameRow("jev same-story", pairIds.map((p) => jevSame.get(p).same.noul), t);
const lunaSame = new Map(pick("luna", "same-story").map((r) => [r.pair, r.answers]));
sameRow("GPT-6 Luna", pairIds.map((p) => (lunaSame.get(p)?.same ? 1 : 0)), 0.5);
for (const p of Object.keys(labels.pairs).map(Number)) {
	const j = jevSame.get(p);
	const mark = labels.pairs[p] === null ? "?" : labels.pairs[p];
	console.error(`pair ${p} label=${mark} jev.same=${j.same.noul} sufficient=${j.sufficient.noul} luna=${lunaSame.get(p)?.same}`);
}
