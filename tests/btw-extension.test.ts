import type { AssistantMessage, AssistantMessageEvent, Context, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import btwExtension from "../extensions/btw.ts";
import type { BtwOverlayResult } from "../extensions/btw-overlay.ts";

interface RegisteredHandler {
	handler: (args: string, ctx: ExtensionCommandContext) => Promise<void>;
}

function setupExtension() {
	let btwCommand: RegisteredHandler | undefined;
	const eventHandlers = new Map<string, Array<() => void>>();

	const pi = {
		registerCommand: vi.fn((name: string, options: RegisteredHandler) => {
			if (name === "btw") {
				btwCommand = options;
			}
		}),
		on: vi.fn((event: string, handler: () => void) => {
			const list = eventHandlers.get(event) ?? [];
			list.push(handler);
			eventHandlers.set(event, list);
		}),
	} as unknown as ExtensionAPI;

	btwExtension(pi);

	if (!btwCommand) {
		throw new Error("Expected /btw command to be registered");
	}

	return {
		runBtw: btwCommand.handler,
		emit(event: string) {
			for (const handler of eventHandlers.get(event) ?? []) {
				handler();
			}
		},
	};
}

function makeFakeStream(deltas: string[]) {
	const finalMessage: AssistantMessage = {
		role: "assistant",
		content: [{ type: "text", text: deltas.join("") }],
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
		timestamp: Date.now(),
	};

	const events: AssistantMessageEvent[] = deltas.map((delta) => ({
		type: "text_delta",
		contentIndex: 0,
		delta,
		partial: finalMessage,
	}));

	return {
		async *[Symbol.asyncIterator]() {
			for (const event of events) {
				yield event;
			}
		},
		result: async () => finalMessage,
	};
}

function makeFakeCtx(options: {
	mode?: "tui" | "rpc" | "print";
	hasModel?: boolean;
	overlayResult?: BtwOverlayResult;
	deltas?: string[];
} = {}) {
	const notify = vi.fn();
	const setEditorText = vi.fn();
	const capturedContexts: Context[] = [];
	const streamSimple = vi.fn((_model: Model<never>, context: Context) => {
		capturedContexts.push(context);
		return makeFakeStream(options.deltas ?? ["Answer ", "from context."]);
	});
	const custom = vi.fn(async () => options.overlayResult ?? { kind: "dismiss" as const });

	const ctx = {
		mode: options.mode ?? "tui",
		model:
			options.hasModel === false
				? undefined
				: { provider: "anthropic", id: "claude-sonnet-4-5", api: "anthropic-messages" },
		getSystemPrompt: () => "System prompt",
		sessionManager: {
			getEntries: () => [],
			getLeafId: () => null,
		},
		modelRegistry: {
			streamSimple,
		},
		ui: {
			notify,
			setEditorText,
			custom,
		},
	} as unknown as ExtensionCommandContext;

	return { ctx, notify, setEditorText, streamSimple, custom, capturedContexts };
}

describe("btwExtension", () => {
	it("shows usage when /btw is run with no args and empty history", async () => {
		const { runBtw } = setupExtension();
		const { ctx, notify } = makeFakeCtx();

		await runBtw("", ctx);
		expect(notify).toHaveBeenCalledWith("Usage: /btw [--split|--floating] <question>", "info");
	});

	it("streams a zero-tool single-turn side question and allows reopening with empty /btw", async () => {
		const { runBtw } = setupExtension();
		const { ctx, custom, capturedContexts } = makeFakeCtx();

		await runBtw("What is the port?", ctx);

		expect(capturedContexts).toHaveLength(1);
		expect(capturedContexts[0]?.tools).toBeUndefined();
		expect(capturedContexts[0]?.systemPrompt).toBe("System prompt");
		expect(custom).toHaveBeenCalledTimes(1);

		// Empty /btw reopens the overlay without making a new model call
		await runBtw("", ctx);
		expect(custom).toHaveBeenCalledTimes(2);
		expect(capturedContexts).toHaveLength(1);
	});

	it("forks Q&A into main editor when overlay returns fork", async () => {
		const { runBtw } = setupExtension();
		const { ctx, setEditorText } = makeFakeCtx({
			overlayResult: {
				kind: "fork",
				exchange: {
					id: 1,
					question: "Check auth.ts",
					answer: "Not in context.",
					modelLabel: "anthropic/claude-sonnet-4-5",
					status: { kind: "done" },
					createdAt: 1,
				},
			},
		});

		await runBtw("Check auth.ts", ctx);
		expect(setEditorText).toHaveBeenCalledTimes(1);
		expect(setEditorText.mock.calls[0]?.[0]).toContain("Check auth.ts");
		expect(setEditorText.mock.calls[0]?.[0]).toContain("Not in context.");
	});

	it("clears history on overlay clear and on session_start", async () => {
		const { runBtw, emit } = setupExtension();
		const { ctx, notify } = makeFakeCtx({ overlayResult: { kind: "clear" } });

		await runBtw("Question 1", ctx);
		expect(notify).toHaveBeenCalledWith("Cleared /btw history.", "info");

		await runBtw("", ctx);
		expect(notify).toHaveBeenLastCalledWith("Usage: /btw [--split|--floating] <question>", "info");

		// Add an exchange, then trigger session_start
		const second = makeFakeCtx({ overlayResult: { kind: "dismiss" } });
		await runBtw("Question 2", second.ctx);
		emit("session_start");

		await runBtw("", second.ctx);
		expect(second.notify).toHaveBeenLastCalledWith("Usage: /btw [--split|--floating] <question>", "info");
	});

	it("reports an error when no model is selected", async () => {
		const { runBtw } = setupExtension();
		const { ctx, notify } = makeFakeCtx({ hasModel: false });

		await runBtw("Any question?", ctx);
		expect(notify).toHaveBeenCalledWith("No active model selected for /btw.", "error");
	});

	it("falls back to notification in non-TUI modes without calling custom overlay", async () => {
		const { runBtw } = setupExtension();
		const { ctx, notify, custom } = makeFakeCtx({ mode: "rpc", deltas: ["Hello ", "RPC"] });

		await runBtw("Quick check", ctx);
		expect(custom).not.toHaveBeenCalled();
		expect(notify).toHaveBeenCalledWith("Hello RPC", "info");
	});
});
