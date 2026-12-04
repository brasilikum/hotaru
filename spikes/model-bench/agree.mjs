import { readFileSync } from "node:fs";
const rows = process.argv.slice(2).flatMap((f) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)))
  .filter((r) => r.task === "score" && r.valid && !r.error)
  .filter((r) => /haiku|mistral|glm/.test(r.model) || (/gemini|deepseek|luna/.test(r.model) && r.reasoning === 0));
const byId = new Map();
for (const r of rows) { const s = JSON.parse(r.text); (byId.get(r.id) ?? byId.set(r.id, []).get(r.id)).push({ model: r.model.split("/")[1], s }); }
const median = (a) => { const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
const dev = {}; const spread = {};
for (const list of byId.values()) {
  if (list.length < 5) continue;
  for (const k of ["signal", "facts", "hype"]) {
    const med = median(list.map((x) => x.s[k]));
    for (const x of list) { (dev[x.model] ??= { signal: [], facts: [], hype: [] })[k].push(Math.abs(x.s[k] - med)); (spread[x.model] ??= { signal: [], facts: [], hype: [] })[k].push(x.s[k]); }
  }
}
const avg = (a) => (a.reduce((s, x) => s + x, 0) / a.length).toFixed(1);
const sd = (a) => { const m = a.reduce((s, x) => s + x, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length).toFixed(0); };
console.log("mean |score - consensus median| (lower = closer to the group), and score spread (sd; higher = uses the scale)");
console.log("model".padEnd(34), "dSignal dFacts dHype | sdSignal sdFacts sdHype");
for (const [m, d] of Object.entries(dev)) console.log(m.padEnd(34), avg(d.signal).padStart(7), avg(d.facts).padStart(6), avg(d.hype).padStart(5), "|", sd(spread[m].signal).padStart(8), sd(spread[m].facts).padStart(7), sd(spread[m].hype).padStart(6));
