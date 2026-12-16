import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { copyToClipboard } from "./btw-clipboard.ts";
import { buildBtwContext, formatForkPrompt } from "./btw-context.ts";
import { type BtwExchange, BtwOverlayComponent, type BtwOverlayResult } from "./btw-overlay.ts";

const OVERLAY_OPTIONS = {
	anchor: "center" as const,
	width: "80%" as const,
	minWidth: 50,
	maxHeight: "82%" as const,
};

function formatErrorMessage(error: unknown): string {
	if (error instanceof Error && error.message.trim().length > 0) {
		return error.message.trim();
	}
	return String(error);
}

export default function btwExtension(pi: ExtensionAPI): void {
	const exchanges: BtwExchange[] = [];
	let nextExchangeId = 1;

	const resetHistory = (): void => {
		exchanges.length = 0;
	};

	pi.on("session_start", resetHistory);
	pi.on("session_shutdown", resetHistory);

	async function openOverlay(
		ctx: ExtensionCommandContext,
		initialIndex: number,
		onAbort: () => void,
		onComponentReady?: (component: BtwOverlayComponent) => void,
	): Promise<BtwOverlayResult | undefined> {
		return ctx.ui.custom<BtwOverlayResult>(
			(tui, theme, _keybindings, done) => {
				const component = new BtwOverlayComponent({
					tui,
					theme,
					exchanges,
					initialIndex,
					onAbort,
					onCopy: copyToClipboard,
					onDone: done,
				});
				onComponentReady?.(component);
				return component;
			},
			{
				overlay: true,
				overlayOptions: OVERLAY_OPTIONS,
			},
		);
	}

	function applyOverlayResult(ctx: ExtensionCommandContext, result: BtwOverlayResult | undefined): void {
		if (!result) {
			return;
		}
		switch (result.kind) {
			case "dismiss":
				return;
			case "fork": {
				const prompt = formatForkPrompt({
					question: result.exchange.question,
					answer: result.exchange.answer,
				});
				ctx.ui.setEditorText(prompt);
				ctx.ui.notify("Forked /btw into editor. Press Enter to send with full tool access.", "info");
				return;
			}
			case "clear": {
				resetHistory();
				ctx.ui.notify("Cleared /btw history.", "info");
				return;
			}
			default: {
				const _exhaustive: never = result;
				return _exhaustive;
			}
		}
	}

	pi.registerCommand("btw", {
		description: "Ask a one-off side question without polluting session history (Claude Code /btw parity)",
		handler: async (args, ctx) => {
			const question = args.trim();

			// Empty `/btw` reopens the most recent side exchange in TUI mode.
			if (question.length === 0) {
				if (exchanges.length === 0) {
					ctx.ui.notify("Usage: /btw <question>", "info");
					return;
				}
				if (ctx.mode !== "tui") {
					const latest = exchanges[exchanges.length - 1];
					if (latest) {
						ctx.ui.notify(`Q: ${latest.question}\n\n${latest.answer}`, "info");
					}
					return;
				}
				const result = await openOverlay(ctx, exchanges.length - 1, () => {});
				applyOverlayResult(ctx, result);
				return;
			}

			const model = ctx.model;
			if (!model) {
				ctx.ui.notify("No active model selected for /btw.", "error");
				return;
			}

			const context = buildBtwContext({
				entries: ctx.sessionManager.getEntries(),
				leafId: ctx.sessionManager.getLeafId(),
				systemPrompt: ctx.getSystemPrompt(),
				question,
			});

			const exchange: BtwExchange = {
				id: nextExchangeId++,
				question,
				answer: "",
				modelLabel: `${model.provider}/${model.id}`,
				status: { kind: "streaming" },
				createdAt: Date.now(),
			};
			exchanges.push(exchange);
			const exchangeIndex = exchanges.length - 1;

			const abortController = new AbortController();
			let overlayComponent: BtwOverlayComponent | undefined;

			const notifyOverlay = (): void => {
				overlayComponent?.update();
			};

			const runStream = async (): Promise<void> => {
				try {
					const stream = ctx.modelRegistry.streamSimple(model, context, {
						signal: abortController.signal,
					});

					for await (const event of stream) {
						if (event.type === "text_delta") {
							exchange.answer += event.delta;
							notifyOverlay();
						} else if (event.type === "error") {
							if (abortController.signal.aborted) {
								exchange.status = { kind: "cancelled" };
							} else {
								exchange.status = {
									kind: "error",
									message: event.error.errorMessage ?? "Model request failed.",
								};
							}
							notifyOverlay();
							return;
						}
					}

					const finalMessage = await stream.result();
					if (abortController.signal.aborted) {
						exchange.status = { kind: "cancelled" };
					} else if (finalMessage.stopReason === "error") {
						exchange.status = {
							kind: "error",
							message: finalMessage.errorMessage ?? "Model request failed.",
						};
					} else {
						if (exchange.answer.length === 0) {
							const textBlocks = finalMessage.content
								.filter((block): block is Extract<typeof block, { type: "text" }> => block.type === "text")
								.map((block) => block.text)
								.join("");
							exchange.answer = textBlocks;
						}
						exchange.status = { kind: "done" };
					}
					notifyOverlay();
				} catch (error) {
					if (abortController.signal.aborted) {
						exchange.status = { kind: "cancelled" };
					} else {
						exchange.status = { kind: "error", message: formatErrorMessage(error) };
					}
					notifyOverlay();
				}
			};

			// Non-TUI mode (RPC / print / SDK): await completion and emit a notification without touching session history.
			if (ctx.mode !== "tui") {
				await runStream();
				if (exchange.status.kind === "error") {
					ctx.ui.notify(`/btw error: ${exchange.status.message}`, "error");
				} else if (exchange.answer.trim().length > 0) {
					ctx.ui.notify(exchange.answer, "info");
				}
				return;
			}

			// TUI mode: stream live into a floating dismissible overlay.
			const streamPromise = runStream();
			const result = await openOverlay(
				ctx,
				exchangeIndex,
				() => {
					abortController.abort();
				},
				(component) => {
					overlayComponent = component;
					component.update();
				},
			);

			// Ensure any still-running stream is aborted if the overlay closes early.
			if (exchange.status.kind === "streaming") {
				abortController.abort();
			}
			await streamPromise;

			applyOverlayResult(ctx, result);
		},
	});
}
