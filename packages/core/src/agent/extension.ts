// The agent's tools as a pi-durable extension (SI-549): installed in the harness the pipeline
// opens, so the chat's conversations can call them. Each call runs as its own durable task; it
// finds its user through the conversation (chat_conversations), never from the arguments.
import { defineExtension, defineTool, type Extension } from '@earendil-works/pi-durable';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { chatConversations } from '../db/schema.ts';
import { AGENT_TOOLS, runAgentTool } from './tools.ts';
import type { ViewSpec } from './views.ts';

/** The reader a conversation belongs to. */
export function userOfConversation(db: Db, conversationId: number): string | undefined {
	return db
		.select({ userId: chatConversations.userId })
		.from(chatConversations)
		.where(eq(chatConversations.conversationId, conversationId))
		.get()?.userId;
}

export const AGENT_EXTENSION = 'hotaru.agent';

/**
 * What a tool result carries for the panel, besides the text for the model: the change it logged
 * (SI-549), or the view to show (SI-548).
 */
export type ToolResultDetails =
	{ actionId: string; status: string; summary: string } | { view: ViewSpec } | null;

export function agentToolsExtension(db: Db, options: { now?: () => Date } = {}): Extension {
	const now = options.now ?? (() => new Date());
	return defineExtension({
		name: AGENT_EXTENSION,
		tools: AGENT_TOOLS.map((tool) =>
			defineTool({
				name: tool.name,
				description: tool.description,
				parameters: tool.parameters,
				// Changes one after another, in the order the model asked for them.
				...(tool.kind === 'read' ? {} : { executionMode: 'sequential' as const }),
				execute: async (args, api) => {
					const userId = userOfConversation(db, api.conversationId as number);
					if (!userId) throw new Error('This conversation belongs to no reader.');
					const result = runAgentTool(
						db,
						userId,
						tool.name,
						(args ?? {}) as Record<string, unknown>,
						api.callId,
						now()
					);
					const details: ToolResultDetails = result.action
						? {
								actionId: result.action.id,
								status: result.action.status,
								summary: result.action.summary
							}
						: result.view
							? { view: result.view }
							: null;
					return { output: [{ type: 'text', text: result.text }], details };
				}
			})
		)
	});
}
