// A second, independent client. It knows nothing about the harness: it only talks HTTP to the server.
//
//   node src/client.ts                 → follow the live event stream (SSE)
//   node src/client.ts ask "question"  → submit, then wait for the answer
//   node src/client.ts digest          → submit the default 3-URL digest, then wait

const BASE = process.env.SPIKE_URL ?? "http://127.0.0.1:4711";
const [command = "watch", ...rest] = process.argv.slice(2);

const post = async (path: string, body: unknown): Promise<{ submissionId: string }> => {
	const response = await fetch(`${BASE}${path}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	return (await response.json()) as { submissionId: string };
};

const waitFor = async (id: string): Promise<void> => {
	console.log(`[client] waiting for ${id} …`);
	const response = await fetch(`${BASE}/wait/${encodeURIComponent(id)}`);
	console.log(JSON.stringify(await response.json(), null, 2));
};

if (command === "ask") {
	const { submissionId } = await post("/ask", { text: rest.join(" ") });
	await waitFor(submissionId);
} else if (command === "digest") {
	const { submissionId } = await post("/digest", {});
	await waitFor(submissionId);
} else {
	const response = await fetch(`${BASE}/events`);
	if (!response.body) throw new Error("No event stream");
	const decoder = new TextDecoder();
	let buffer = "";
	for await (const chunk of response.body) {
		buffer += decoder.decode(chunk, { stream: true });
		let index: number;
		while ((index = buffer.indexOf("\n\n")) >= 0) {
			const line = buffer.slice(0, index).replace(/^data: /, "");
			buffer = buffer.slice(index + 2);
			const event = JSON.parse(line) as Record<string, unknown>;
			const { type, conversation, ...data } = event;
			console.log(`[client] ${String(type).padEnd(10)} ${String(conversation ?? "").padEnd(14)} ${JSON.stringify(data)}`);
		}
	}
}
