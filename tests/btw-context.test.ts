import type { Message } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
	BTW_SIDE_QUESTION_PREAMBLE,
	buildBtwContext,
	formatForkPrompt,
	trimIncompleteTrailingToolTurns,
} from "../extensions/btw-context.ts";

function makeUserEntry(id: string, parentId: string | null, text: string): SessionEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp: "2026-01-01T00:00:00.000Z",
		message: {
			role: "user",
			content: text,
			timestamp: 1000,
		},
	};
}

function makeAssistantEntry(
	id: string,
	parentId: string | null,
	content: Extract<Message, { role: "assistant" }>["content"],
): SessionEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp: "2026-01-01T00:00:01.000Z",
		message: {
			role: "assistant",
			content,
			api: "anthropic-messages",
			provider: "anthropic",
			model: "claude-sonnet-4-5",
			usage: {
				input: 10,
				output: 5,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 15,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp: 2000,
		},
	};
}

function makeToolResultEntry(id: string, parentId: string | null, toolCallId: string, text: string): SessionEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp: "2026-01-01T00:00:02.000Z",
		message: {
			role: "toolResult",
			toolCallId,
			toolName: "read",
			content: [{ type: "text", text }],
			isError: false,
			timestamp: 3000,
		},
	};
}

describe("buildBtwContext", () => {
	it("preserves systemPrompt verbatim, sends zero tools, and appends framed side question", () => {
		const entries: SessionEntry[] = [
			makeUserEntry("u1", null, "Read config.json"),
			makeAssistantEntry("a1", "u1", [{ type: "text", text: "The port is 8080." }]),
		];

		const ctx = buildBtwContext({
			entries,
			leafId: "a1",
			systemPrompt: "You are Pi.",
			question: "What port was that again?",
			now: 9999,
		});

		expect(ctx.systemPrompt).toBe("You are Pi.");
		expect(ctx.tools).toBeUndefined();
		expect(ctx.messages).toHaveLength(3);
		const last = ctx.messages[2];
		expect(last?.role).toBe("user");
		expect(last?.role === "user" ? last.content : "").toContain(BTW_SIDE_QUESTION_PREAMBLE);
		expect(last?.role === "user" ? last.content : "").toContain("What port was that again?");
	});

	it("trims incomplete trailing tool calls when the main agent is mid-execution", () => {
		const entries: SessionEntry[] = [
			makeUserEntry("u1", null, "Check both files"),
			makeAssistantEntry("a1", "u1", [
				{ type: "toolCall", id: "tc-1", name: "read", arguments: { path: "a.ts" } },
				{ type: "toolCall", id: "tc-2", name: "read", arguments: { path: "b.ts" } },
			]),
			makeToolResultEntry("tr1", "a1", "tc-1", "contents of a.ts"),
		];

		const ctx = buildBtwContext({
			entries,
			leafId: "tr1",
			systemPrompt: "Sys",
			question: "Which files are we checking?",
		});

		// Only u1 + our /btw question remain; incomplete a1 + partial tr1 are trimmed.
		expect(ctx.messages).toHaveLength(2);
		expect(ctx.messages[0]?.role).toBe("user");
		expect(ctx.messages[1]?.role).toBe("user");
	});

	it("keeps completed trailing tool calls intact for prompt cache reuse", () => {
		const entries: SessionEntry[] = [
			makeUserEntry("u1", null, "Read a.ts"),
			makeAssistantEntry("a1", "u1", [
				{ type: "toolCall", id: "tc-1", name: "read", arguments: { path: "a.ts" } },
			]),
			makeToolResultEntry("tr1", "a1", "tc-1", "export const port = 3000;"),
		];

		const ctx = buildBtwContext({
			entries,
			leafId: "tr1",
			systemPrompt: "Sys",
			question: "What port is in a.ts?",
		});

		expect(ctx.messages).toHaveLength(4);
		expect(ctx.messages.map((m) => m.role)).toEqual(["user", "assistant", "toolResult", "user"]);
	});
});

describe("trimIncompleteTrailingToolTurns", () => {
	it("handles empty message arrays", () => {
		expect(trimIncompleteTrailingToolTurns([])).toEqual([]);
	});
});

describe("formatForkPrompt", () => {
	it("includes question and prior context-only answer", () => {
		const prompt = formatForkPrompt({
			question: "Where is auth configured?",
			answer: "I do not see auth config in this conversation.",
		});
		expect(prompt).toContain("Where is auth configured?");
		expect(prompt).toContain("I do not see auth config in this conversation.");
	});

	it("returns just the question when answer is empty", () => {
		expect(formatForkPrompt({ question: "Check auth.ts", answer: "   " })).toBe("Check auth.ts");
	});
});
