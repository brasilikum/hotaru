import { readFileSync, writeFileSync } from "node:fs";
const audit = JSON.parse(readFileSync(process.argv[2], "utf8"));
// Deterministic shuffle so the sample is reproducible.
let seed = 42; const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const active = audit.filter((f) => f.status === "ok" && f.newestDays !== null && f.newestDays <= 14);
const pick = (list, n) => list.map((f) => [rand(), f]).sort((a, b) => a[0] - b[0]).slice(0, n).map(([, f]) => f);
const chosen = [...pick(active.filter((f) => f.kind !== "youtube"), 75), ...pick(active.filter((f) => f.kind === "youtube"), 50)];
const decode = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&");
const text = (s) => decode(s ?? "").replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/\s+/g, " ").trim();
const tag = (block, names) => { for (const n of names) { const m = block.match(new RegExp(`<${n}\\b[^>]*>([\\s\\S]*?)</${n}>`)); if (m && m[1].trim()) return m[1]; } };
const items = [];
for (const feed of chosen) {
  try {
    const body = await (await fetch(feed.url, { signal: AbortSignal.timeout(15000), headers: { "user-agent": "hotaru-inventory/0.1 (+https://github.com/kogakure/hotaru)" } })).text();
    const block = body.match(/<(item|entry)\b[\s\S]*?<\/\1>/)?.[0];
    if (!block) continue;
    const link = tag(block, ["link"]) ?? block.match(/<link[^>]*href="([^"]+)"/)?.[1];
    const content = text(tag(block, ["content:encoded", "content", "media:description", "description", "summary"]));
    items.push({ id: items.length + 1, source: feed.title, kind: feed.kind, folders: feed.folders, title: text(tag(block, ["title"])), link: decode(link ?? "").trim(), published: text(tag(block, ["pubDate", "published", "updated"])), content: content.slice(0, 8000), contentChars: content.length });
  } catch {}
  if (items.filter((i) => i.kind !== "youtube").length >= 60 && items.filter((i) => i.kind === "youtube").length >= 40) break;
}
const art = items.filter((i) => i.kind !== "youtube").slice(0, 60), yt = items.filter((i) => i.kind === "youtube").slice(0, 40);
const sample = [...art, ...yt].map((i, n) => ({ ...i, id: n + 1 }));
writeFileSync(process.argv[3], JSON.stringify(sample, null, 1));
const chars = (l) => l.map((i) => i.contentChars).sort((a, b) => a - b);
const stat = (l) => { const c = chars(l); return `n=${c.length} median=${c[c.length >> 1]} p90=${c[Math.floor(c.length * 0.9)]} empty=${c.filter((x) => x < 50).length}`; };
console.log("articles:", stat(art)); console.log("youtube:", stat(yt));
