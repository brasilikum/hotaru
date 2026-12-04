// Usage: node story-pairs.mjs <feed-audit.json> <out.json>
// Fetches recent items from active non-YouTube feeds and lists title pairs that share words,
// as candidates for hand-labelled same-story pairs.
import { readFileSync, writeFileSync } from "node:fs";
const audit = JSON.parse(readFileSync(process.argv[2], "utf8"));
const active = audit.filter((f) => f.status === "ok" && f.kind !== "youtube" && f.newestDays !== null && f.newestDays <= 3);
const decode = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&");
const text = (s) => decode(s ?? "").replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/\s+/g, " ").trim();
const tag = (block, names) => { for (const n of names) { const m = block.match(new RegExp(`<${n}\\b[^>]*>([\\s\\S]*?)</${n}>`)); if (m && m[1].trim()) return m[1]; } };
const items = [];
let next = 0;
await Promise.all(Array.from({ length: 12 }, async () => {
  while (next < active.length) {
    const feed = active[next++];
    try {
      const body = await (await fetch(feed.url, { signal: AbortSignal.timeout(15000), headers: { "user-agent": "hotaru-inventory/0.1 (+https://github.com/kogakure/hotaru)" } })).text();
      for (const block of (body.match(/<(item|entry)\b[\s\S]*?<\/\1>/g) ?? []).slice(0, 8)) {
        const published = Date.parse(text(tag(block, ["pubDate", "published", "updated", "dc:date"])));
        if (!(Date.now() - published < 4 * 86400e3)) continue;
        items.push({ source: feed.title, folders: feed.folders, title: text(tag(block, ["title"])), excerpt: text(tag(block, ["content:encoded", "content", "description", "summary"])).slice(0, 1200) });
      }
    } catch {}
  }
}));
const STOP = new Set("the a an and or of to in on for with is are was be by at from as it its this that how why what new you your i my we our der die das und ist ein eine mit von zu im den des für auf nicht sich über".split(" "));
const words = (t) => new Set(t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !STOP.has(w)));
const ws = items.map((i) => words(i.title));
const pairs = [];
for (let a = 0; a < items.length; a++) for (let b = a + 1; b < items.length; b++) {
  if (items[a].source === items[b].source) continue;
  const shared = [...ws[a]].filter((w) => ws[b].has(w));
  if (shared.length >= 2 || (shared.length === 1 && shared[0].length >= 6 && /^[A-Z\d]/.test(items[a].title.split(/\s+/).find((w) => w.toLowerCase().includes(shared[0])) ?? "")))
    pairs.push({ shared, score: shared.length / Math.min(ws[a].size, ws[b].size), a: items[a], b: items[b] });
}
pairs.sort((x, y) => y.score - x.score);
writeFileSync(process.argv[3], JSON.stringify({ items: items.length, pairs: pairs.slice(0, 150) }, null, 1));
console.log(`${active.length} feeds, ${items.length} items, ${pairs.length} candidate pairs`);
