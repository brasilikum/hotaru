// SI-512 spike: one process owns a durable harness on SQLite and serves it over HTTP to any number of clients.
//
// - Tool:      fetch_url  (replay-safe GET, slowed down on purpose so you have time to kill the process)
// - Subagent:  summarize  (a child conversation owned by the tool call, without tools of its own)
// - Clients:   POST /digest or /ask to submit, GET /events for a live SSE stream, GET /wait/:id to block on an answer
//
// Run:  OPENROUTER_API_KEY=... node src/server.ts
// Without a key it uses a scripted faux model, good enough for a smoke test of the wiring.

import { lookup } from "node:dns/promises";
import { mkdirSync } from "node:fs";
import { BlockList, isIP } from "node:net";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname } from "node:path";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import {
	AssistantEntry,
	type ConversationId,
	configure,
	createRegistry,
	defineExtension,
	defineTool,
	type EntryId,
	type EntryRecord,
	type Extension,
	Harness,
	LiveDoc,
	type LiveState,
	type SubmissionId,
	type ToolExecutionApi,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj, str } from "@earendil-works/pi-schema";

const context = BACKGROUND_CONTEXT;
const PORT = Number(process.env.SPIKE_PORT ?? 4711);
const DB_PATH = process.env.SPIKE_DB ?? "data/spike.sqlite";
const FETCH_DELAY_MS = Number(process.env.SPIKE_FETCH_DELAY_MS ?? 3000);
const MAX_PAGE_CHARS = 6000;
const DEFAULT_URLS = [
	"https://example.com",
	"https://en.wikipedia.org/wiki/Firefly",
	"https://earendil.com/posts/pi-durable/",
];

const log = (...parts: unknown[]): void => console.log(new Date().toISOString().slice(11, 23), ...parts);

// ─── Model ──────────────────────────────────────────────────────────────────

const models = createModels();
let model: { provider: string; modelId: string };
if (process.env.OPENROUTER_API_KEY) {
	models.setProvider(openrouterProvider());
	model = { provider: "openrouter", modelId: process.env.SPIKE_MODEL ?? "deepseek/deepseek-v4.1-flash" };
} else {
	// Scripted answers, consumed in order across parent and child: fetch, delegate, child summary, final digest.
	const faux = fauxProvider();
	models.setProvider(faux.provider);
	model = { provider: "faux", modelId: "faux-1" };
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("fetch_url", { url: DEFAULT_URLS[0] }, { id: "c1" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxToolCall("summarize", { text: "Example Domain ..." }, { id: "c2" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxText("A placeholder page for documentation examples.")]),
		fauxAssistantMessage([fauxText("Digest:\n- example.com: a placeholder page for documentation examples.")]),
	]);
	log("No OPENROUTER_API_KEY: using the scripted faux model (first request only).");
}

// ─── Tools ──────────────────────────────────────────────────────────────────

const sleep = (ms: number, signal: AbortSignal | undefined): Promise<void> =>
	new Promise((resolve, reject) => {
		const timer = setTimeout(resolve, ms);
		signal?.addEventListener("abort", () => (clearTimeout(timer), reject(signal.reason)), { once: true });
	});

const htmlToText = (html: string): string =>
	html
		.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/g, " ")
		.replace(/&amp;/g, "&")
		.replace(/\s+/g, " ")
		.trim();

// SSRF guard: only public http(s) hosts, re-checked on every redirect hop.
// net.BlockList parses addresses itself and checks IPv4-mapped IPv6 (e.g. [::ffff:7f00:1]) against the IPv4 rules,
// so the hex form can't slip through. Don't add ::ffff:0:0/96: BlockList would then match every IPv4 address.
const blocked = new BlockList();
for (const [net, prefix] of [
	["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
	["172.16.0.0", 12], ["192.168.0.0", 16], ["224.0.0.0", 3],
] as const) blocked.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
	["::", 128], ["::1", 128], ["64:ff9b::", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) blocked.addSubnet(net, prefix, "ipv6");

const isPrivateAddress = (address: string): boolean => {
	const family = isIP(address);
	if (family === 0) return true; // unparseable: fail closed
	return blocked.check(address, family === 6 ? "ipv6" : "ipv4");
};

const assertPublicUrl = async (raw: string): Promise<URL> => {
	const url = new URL(raw);
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`Only http(s) URLs: ${raw}`);
	const host = url.hostname.replace(/^\[|\]$/g, "");
	const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
	if (addresses.some(({ address }) => isPrivateAddress(address))) throw new Error(`Blocked non-public host: ${host}`);
	return url;
};

const safeFetch = async (raw: string, init: RequestInit): Promise<Response> => {
	let url = await assertPublicUrl(raw);
	for (let hop = 0; hop < 5; hop++) {
		const response = await fetch(url, { ...init, redirect: "manual" });
		const location = response.headers.get("location");
		if (response.status < 300 || response.status >= 400 || !location) return response;
		url = await assertPublicUrl(new URL(location, url).href);
	}
	throw new Error(`Too many redirects: ${raw}`);
};

const fetchUrl = defineTool({
	name: "fetch_url",
	description: "Fetch a web page and return its readable text (truncated).",
	parameters: obj({ url: str({ description: "Absolute http(s) URL" }) }),
	// A GET has no side effects, so rerunning it after a crash is fine. Without this, a call cut off by a crash
	// is NOT rerun: the model gets an `interrupted` error result instead.
	replay: "safe",
	execute: async (args, api, callContext) => {
		log(`[tool] fetch_url EXECUTING ${args.url} (task ${api.taskId})`);
		api.output(`waiting ${FETCH_DELAY_MS} ms before fetching (time to kill -9)\n`);
		await sleep(FETCH_DELAY_MS, callContext.abortSignal);
		const response = await safeFetch(args.url, {
			signal: callContext.abortSignal,
			headers: { "user-agent": "hotaru-spike/0.0 (pi-durable learning project)" },
		});
		if (!response.ok) throw new Error(`HTTP ${response.status} for ${args.url}`);
		const text = htmlToText(await response.text()).slice(0, MAX_PAGE_CHARS);
		log(`[tool] fetch_url done ${args.url} (${text.length} chars)`);
		return { output: [{ type: "text", text }] };
	},
});

async function answerText(api: ToolExecutionApi, answer: EntryId, callContext: Context): Promise<string> {
	const entry = await api.commit((tx) => tx.entry(AssistantEntry, answer), callContext);
	const message = entry?.model?.[0] as AssistantMessage | undefined;
	return (message?.content ?? []).flatMap((c) => (c.type === "text" ? [c.text] : [])).join("");
}

// The subagent: a child conversation owned by this tool call. Pattern from pi-durable's example 21.
const Spike: Extension = defineExtension({
	name: "spike",
	tools: [
		fetchUrl,
		defineTool({
			name: "summarize",
			description: "Delegate summarizing a text to a subagent. Returns a 2-3 sentence summary.",
			// Note: pi-schema fields are required by default; the model's call fails validation if one is missing.
			parameters: obj({ text: str({ description: "The text to summarize" }) }),
			// Safe to rerun: a rerun finds the child it already created and the submission it already made.
			replay: "safe",
			execute: async (args, api, callContext) => {
				log(`[tool] summarize EXECUTING (task ${api.taskId})`);
				const child = await api.commit(async (tx) => {
					const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
					if (existing !== undefined) return existing.id;
					const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
					// No tools for the child: it only writes.
					await configure(tx, created.id, {
						extensions: { remove: [Spike] },
						instructions: "You summarize text for a news reader. Plain prose, no preamble.",
					});
					return created.id;
				}, callContext);
				await api.details({ conversationId: child }, callContext);
				const handle = (await api.conversation(child, callContext))!;
				const content = `Summarize in at most 3 sentences:\n\n${args.text}`;
				const request = { type: "input", content, requestId: `summarize:${api.taskId}` } as const;
				const settled = await (await handle.submit(request, callContext)).wait(callContext);
				if (settled.status !== "done" || settled.type !== "input") throw new Error(`Subagent: ${settled.status}`);
				return { output: [{ type: "text", text: await answerText(api, settled.answer, callContext) }] };
			},
		}),
	],
});

// ─── Harness ────────────────────────────────────────────────────────────────

mkdirSync(dirname(DB_PATH), { recursive: true });
const registry = createRegistry();
registry.install(Spike);

const harness = await Harness.open(
	await openNodeSqliteStorage(DB_PATH),
	{
		models,
		registry,
		identity: { attribution: { name: "hotaru-spike", url: "https://github.com/kogakure/hotaru" } },
		settings: { toolExecution: "sequential", retry: { maxRetries: 2 } },
		onReport: (report) => log(`[report] ${report.kind}`, report.error instanceof Error ? report.error.message : ""),
	},
	context,
);

const root = await harness.root(context, {
	agent: {
		model,
		maxTurns: 20,
		instructions: [
			"You build a short news digest.",
			"For each URL you get: call fetch_url, then call summarize with the fetched text.",
			"Handle the URLs one at a time, in order.",
			"Finish with a bulleted digest: one bullet per URL with its summary.",
		].join(" "),
	},
});

// What survived the last process: every live task is in storage, nothing is in memory yet.
const graph = await harness.watchTaskGraph(context);
const pending = Object.values(graph.value.tasks);
log(`Opened ${DB_PATH}: ${pending.length} live task(s) from a previous process`);
for (const node of pending) log(`  task ${node.id} ${node.kind} ${node.state.status}`);
await graph.stop();

harness.resume(); // continue whatever the last process left unfinished

// ─── Fan-out: one watch per conversation, broadcast to SSE clients ───────────

type SpikeEvent = { type: string; conversation: string; [key: string]: unknown };
const clients = new Set<ServerResponse>();
const broadcast = (event: SpikeEvent): void => {
	const line = `data: ${JSON.stringify(event)}\n\n`;
	for (const client of clients) client.write(line);
};

const textOf = (entry: EntryRecord): string | undefined => {
	const message = entry.model?.[0] as
		| { role: string; content: string | Array<{ type: string; text?: string; name?: string; arguments?: unknown }> }
		| undefined;
	if (message === undefined) return undefined;
	if (typeof message.content === "string") return message.content;
	return message.content
		.map((c) => (c.type === "text" ? c.text : c.type === "toolCall" ? `→ ${c.name}(${JSON.stringify(c.arguments)})` : ""))
		.filter(Boolean)
		.join(" ");
};

const watched = new Set<ConversationId>();
const watchConversation = async (id: ConversationId, label: string): Promise<void> => {
	watched.add(id);
	const conversation = (await harness.conversation(id, context))!;
	const watch = await conversation.watch(context);
	let newest = watch.value.entries.at(-1)?.id ?? 0;
	const toolStatus = new Map<string, string>();
	let lastFailure = watch.value.docs["pi.live"] ? (watch.value.docs["pi.live"] as LiveState).runFailure?.taskId : undefined;
	watch.start(async (call) => {
		if (call.kind !== "value") return;
		const { value } = call;
		for (const entry of value.entries) {
			if (entry.id <= newest) continue;
			const text = textOf(entry);
			if (text) broadcast({ type: "entry", conversation: label, kind: entry.kind, text: text.slice(0, 400) });
		}
		newest = value.entries.at(-1)?.id ?? newest;
		const live = value.docs["pi.live"] as LiveState | undefined;
		for (const slot of live?.tools ?? []) {
			if (toolStatus.get(slot.callId) !== slot.status) {
				toolStatus.set(slot.callId, slot.status);
				broadcast({ type: "tool", conversation: label, name: slot.name, status: slot.status });
			}
			const child = (slot.details as { conversationId?: ConversationId } | undefined)?.conversationId;
			if (child !== undefined && !watched.has(child)) await watchConversation(child, `${label}/subagent`);
		}
		// A failed run (model error, rate limit, turn limit…) is NOT an onReport event: it only shows up here.
		const failure = live?.runFailure;
		if (failure && failure.taskId !== lastFailure) {
			lastFailure = failure.taskId;
			log(`[run] ${label} failed: ${failure.reason} ${String(failure.detail ?? "").slice(0, 200)}`);
			broadcast({ type: "run-failed", conversation: label, ...failure });
		}
	});
};
await watchConversation(root.id, "root");

// ─── HTTP ───────────────────────────────────────────────────────────────────

const readJson = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
	let body = "";
	for await (const chunk of req) body += chunk;
	return body ? (JSON.parse(body) as Record<string, unknown>) : {};
};
const send = (res: ServerResponse, status: number, data: unknown): void => {
	res.writeHead(status, { "content-type": "application/json" });
	res.end(`${JSON.stringify(data, null, 2)}\n`);
};

const submit = async (content: string, requestId: string | undefined): Promise<SubmissionId> => {
	// Same requestId → same submission, also across restarts. That is the client's idempotency key.
	const submission = await root.submit({ type: "input", content, ...(requestId ? { requestId } : {}) }, context);
	log(`[submit] ${submission.id}${requestId ? ` (requestId ${requestId})` : ""}`);
	return submission.id;
};

const server = createServer(async (req, res) => {
	try {
		const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
		if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true, pid: process.pid });
		// CSRF guard: a browser can only send application/json cross-origin after a CORS preflight, which this
		// server never answers. So websites can't make the local agent fetch things or spend credit.
		if (req.method === "POST" && !req.headers["content-type"]?.startsWith("application/json")) {
			return send(res, 415, { error: "content-type must be application/json" });
		}
		if (req.method === "POST" && url.pathname === "/digest") {
			const body = await readJson(req);
			const urls = (body.urls as string[] | undefined) ?? DEFAULT_URLS;
			const id = await submit(`Build a digest of these URLs:\n${urls.join("\n")}`, body.requestId as string);
			return send(res, 202, { submissionId: id });
		}
		if (req.method === "POST" && url.pathname === "/ask") {
			const body = await readJson(req);
			return send(res, 202, { submissionId: await submit(String(body.text), body.requestId as string) });
		}
		if (req.method === "GET" && url.pathname.startsWith("/wait/")) {
			const id = Number(url.pathname.slice("/wait/".length)) as unknown as SubmissionId;
			const submission = await harness.submission(id, context);
			if (submission === undefined) return send(res, 404, { error: "unknown submission" });
			const settled = await submission.wait(context);
			if (settled.status !== "done" || settled.type !== "input") return send(res, 200, settled);
			const entry = await root.commit((tx) => tx.entry(AssistantEntry, settled.answer), context);
			return send(res, 200, { status: "done", answer: entry ? textOf(entry) : undefined });
		}
		if (req.method === "GET" && url.pathname === "/status") {
			const live = await harness.snapshot(LiveDoc,root.id, context);
			return send(res, 200, { busy: live?.run !== undefined, live, usage: await harness.usage(context) });
		}
		if (req.method === "GET" && url.pathname === "/transcript") {
			// The newest window of the root transcript (up to 100 entries), as plain text.
			const watch = await root.watch(context, { min: 100, max: 200 });
			const entries = watch.value.entries.map((e) => ({ id: e.id, kind: e.kind, text: textOf(e)?.slice(0, 300) }));
			await watch.stop();
			return send(res, 200, entries);
		}
		if (req.method === "GET" && url.pathname === "/events") {
			res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
			res.write(`data: ${JSON.stringify({ type: "hello", clients: clients.size + 1 })}\n\n`);
			clients.add(res);
			req.on("close", () => clients.delete(res));
			return;
		}
		send(res, 404, { error: "not found" });
	} catch (error) {
		send(res, 500, { error: error instanceof Error ? error.message : String(error) });
	}
});

server.listen(PORT, "127.0.0.1", () => log(`Listening on http://127.0.0.1:${PORT} (pid ${process.pid}, model ${model.provider}/${model.modelId})`));

const shutdown = async (): Promise<void> => {
	log("Shutting down…");
	server.close();
	for (const client of clients) client.end();
	await harness.close(context);
	process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
