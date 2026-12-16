import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import { copyToClipboard } from "./btw-clipboard.ts";
import {
	type BtwConfig,
	isSupportedMultiplexer,
	loadBtwConfig,
	SUPPORTED_MULTIPLEXERS,
	saveBtwConfig,
} from "./btw-config.ts";
import { buildBtwContext, formatForkPrompt } from "./btw-context.ts";
import { detectMultiplexer, launchSplitRightPane } from "./btw-mux.ts";
import { type BtwExchange, BtwOverlayComponent, type BtwOverlayResult } from "./btw-overlay.ts";
import { BtwPaneBridge, getPaneViewerScriptPath } from "./btw-pane-bridge.ts";

const OVERLAY_OPTIONS = {
	anchor: "center" as const,
	width: "80%" as const,
	minWidth: 50,
	maxHeight: "82%" as const,
};

export type DisplayModeOverride = "auto" | "floating" | "split";

export interface ParsedBtwArgs {
	modeOverride: DisplayModeOverride;
	question: string;
}

export function parseBtwArgs(rawArgs: string): ParsedBtwArgs {
	const trimmed = rawArgs.trim();
	if (trimmed === "--split") {
		return { modeOverride: "split", question: "" };
	}
	if (trimmed.startsWith("--split ")) {
		return { modeOverride: "split", question: trimmed.slice("--split ".length).trim() };
	}
	if (trimmed === "--floating") {
		return { modeOverride: "floating", question: "" };
	}
	if (trimmed.startsWith("--floating ")) {
		return { modeOverride: "floating", question: trimmed.slice("--floating ".length).trim() };
	}
	return { modeOverride: "auto", question: trimmed };
}

function formatErrorMessage(error: unknown): string {
	if (error instanceof Error && error.message.trim().length > 0) {
		return error.message.trim();
	}
	return String(error);
}

function formatConfigSummary(config: BtwConfig): string {
	const detected = detectMultiplexer(process.env);
	const muxSummary = SUPPORTED_MULTIPLEXERS.map(
		(mux) => `${mux}:${config.multiplexers[mux] ? "on" : "off"}`,
	).join(" ");
	return [
		`Split right pane: ${config.splitPane ? "enabled" : "disabled"} (mode: ${config.splitPane ? "split" : "floating"})`,
		`Detected multiplexer: ${detected ?? "none"}`,
		`Multiplexers: ${muxSummary}`,
	].join("\n");
}

function parseToggleWord(word: string | undefined): boolean | undefined {
	if (!word) {
		return undefined;
	}
	const lower = word.toLowerCase();
	if (lower === "on" || lower === "enable" || lower === "enabled" || lower === "true" || lower === "1") {
		return true;
	}
	if (lower === "off" || lower === "disable" || lower === "disabled" || lower === "false" || lower === "0") {
		return false;
	}
	return undefined;
}

export default function btwExtension(pi: ExtensionAPI): void {
	const exchanges: BtwExchange[] = [];
	let nextExchangeId = 1;
	let activeAbortController: AbortController | undefined;
	let latestCtx: ExtensionCommandContext | undefined;
	let paneBridge: BtwPaneBridge | undefined;

	const resetHistory = (): void => {
		exchanges.length = 0;
		if (paneBridge?.isViewerAlive()) {
			paneBridge.syncState(exchanges, 0);
		}
	};

	const disposeBridge = (): void => {
		paneBridge?.dispose();
		paneBridge = undefined;
	};

	pi.on("session_start", resetHistory);
	pi.on("session_shutdown", () => {
		activeAbortController?.abort();
		activeAbortController = undefined;
		resetHistory();
		disposeBridge();
	});

	function ensurePaneBridge(): BtwPaneBridge {
		if (!paneBridge) {
			paneBridge = new BtwPaneBridge({
				onAbort: () => {
					activeAbortController?.abort();
				},
				onFork: (exchangeId) => {
					const found = exchanges.find((item) => item.id === exchangeId);
					if (found && latestCtx) {
						latestCtx.ui.setEditorText(
							formatForkPrompt({
								question: found.question,
								answer: found.answer,
							}),
						);
						latestCtx.ui.notify(
							"Forked /btw into editor. Press Enter to send with full tool access.",
							"info",
						);
					}
				},
				onClear: () => {
					resetHistory();
					latestCtx?.ui.notify("Cleared /btw history.", "info");
				},
			});
		}
		paneBridge.startPollingActions();
		return paneBridge;
	}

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

	function tryOpenSplitPane(
		ctx: ExtensionCommandContext,
		activeIndex: number,
		modeOverride: DisplayModeOverride,
	): boolean {
		if (modeOverride === "floating") {
			return false;
		}
		const config = loadBtwConfig();
		const wantsSplit = modeOverride === "split" || config.splitPane;
		if (!wantsSplit) {
			return false;
		}

		const multiplexer = detectMultiplexer(process.env, config);
		if (!multiplexer) {
			if (modeOverride === "split") {
				ctx.ui.notify(
					"No enabled multiplexer detected (rex, cmux, herdr, tmux). Opening floating overlay instead.",
					"warning",
				);
			}
			return false;
		}

		const bridge = ensurePaneBridge();
		bridge.syncState(exchanges, activeIndex);

		if (bridge.isViewerAlive()) {
			return true;
		}

		const launch = launchSplitRightPane({
			multiplexer,
			viewerScriptPath: getPaneViewerScriptPath(),
			stateFilePath: bridge.stateFilePath,
			actionFilePath: bridge.actionFilePath,
		});

		if (!launch.ok) {
			ctx.ui.notify(
				`Failed to open ${multiplexer} split pane (${launch.error ?? "unknown error"}). Falling back to floating overlay.`,
				"warning",
			);
			return false;
		}

		return true;
	}

	pi.registerCommand("btw", {
		description:
			"Ask a one-off side question without polluting session history (supports floating overlay or split right pane)",
		handler: async (args, ctx) => {
			latestCtx = ctx;
			const { modeOverride, question } = parseBtwArgs(args);

			// Empty `/btw` reopens the most recent side exchange.
			if (question.length === 0) {
				if (exchanges.length === 0) {
					ctx.ui.notify("Usage: /btw [--split|--floating] <question>", "info");
					return;
				}
				if (ctx.mode !== "tui") {
					const latest = exchanges[exchanges.length - 1];
					if (latest) {
						ctx.ui.notify(`Q: ${latest.question}\n\n${latest.answer}`, "info");
					}
					return;
				}

				const lastIndex = exchanges.length - 1;
				if (tryOpenSplitPane(ctx, lastIndex, modeOverride)) {
					return;
				}
				const result = await openOverlay(ctx, lastIndex, () => {});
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
			activeAbortController = abortController;
			let overlayComponent: BtwOverlayComponent | undefined;
			let usingSplitPane = false;

			const notifySurface = (): void => {
				overlayComponent?.update();
				if (usingSplitPane && paneBridge) {
					paneBridge.syncState(exchanges, exchangeIndex);
				}
			};

			const runStream = async (): Promise<void> => {
				try {
					const stream = ctx.modelRegistry.streamSimple(model, context, {
						signal: abortController.signal,
					});

					for await (const event of stream) {
						if (event.type === "text_delta") {
							exchange.answer += event.delta;
							notifySurface();
						} else if (event.type === "error") {
							if (abortController.signal.aborted) {
								exchange.status = { kind: "cancelled" };
							} else {
								exchange.status = {
									kind: "error",
									message: event.error.errorMessage ?? "Model request failed.",
								};
							}
							notifySurface();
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
					notifySurface();
				} catch (error) {
					if (abortController.signal.aborted) {
						exchange.status = { kind: "cancelled" };
					} else {
						exchange.status = { kind: "error", message: formatErrorMessage(error) };
					}
					notifySurface();
				} finally {
					if (activeAbortController === abortController) {
						activeAbortController = undefined;
					}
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

			// Split right pane mode (when enabled & inside rex/cmux/herdr/tmux)
			if (tryOpenSplitPane(ctx, exchangeIndex, modeOverride)) {
				usingSplitPane = true;
				// Stream in the background while the split right pane renders live updates.
				void runStream();
				return;
			}

			// Default floating overlay mode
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

			if (exchange.status.kind === "streaming") {
				abortController.abort();
			}
			await streamPromise;

			applyOverlayResult(ctx, result);
		},
	});

	pi.registerCommand("btw:config", {
		description: "Configure /btw floating overlay vs split-right pane mode (rex, cmux, herdr, tmux)",
		getArgumentCompletions: (prefix: string): AutocompleteItem[] | null => {
			const candidates = [
				"status",
				"enable",
				"disable",
				"split on",
				"split off",
				"floating",
				...SUPPORTED_MULTIPLEXERS.flatMap((mux) => [`${mux} on`, `${mux} off`]),
			];
			const matches = candidates
				.filter((item) => item.startsWith(prefix.trim().toLowerCase()))
				.map((value) => ({ value, label: value }));
			return matches.length > 0 ? matches : null;
		},
		handler: async (args, ctx) => {
			const config = loadBtwConfig();
			const tokens = args
				.trim()
				.split(/\s+/)
				.filter((token) => token.length > 0);

			if (tokens.length === 0) {
				if (!ctx.hasUI) {
					ctx.ui.notify(formatConfigSummary(config), "info");
					return;
				}
				const detected = detectMultiplexer(process.env);
				const splitLabel = `Split right pane: ${config.splitPane ? "Enabled" : "Disabled"} (toggle)`;
				const muxLabels = SUPPORTED_MULTIPLEXERS.map(
					(mux) => `Multiplexer ${mux}: ${config.multiplexers[mux] ? "Enabled" : "Disabled"} (toggle)`,
				);
				const statusLabel = `Show status (detected: ${detected ?? "none"})`;
				const choice = await ctx.ui.select("pi-btw display configuration", [
					splitLabel,
					...muxLabels,
					statusLabel,
				]);
				if (!choice) {
					return;
				}
				if (choice === splitLabel) {
					config.splitPane = !config.splitPane;
					saveBtwConfig(config);
					ctx.ui.notify(
						`pi-btw split right pane ${config.splitPane ? "enabled" : "disabled"}.`,
						"info",
					);
					return;
				}
				const muxIdx = muxLabels.indexOf(choice);
				const selectedMux = muxIdx >= 0 ? SUPPORTED_MULTIPLEXERS[muxIdx] : undefined;
				if (selectedMux) {
					config.multiplexers[selectedMux] = !config.multiplexers[selectedMux];
					saveBtwConfig(config);
					ctx.ui.notify(
						`pi-btw multiplexer ${selectedMux} ${config.multiplexers[selectedMux] ? "enabled" : "disabled"}.`,
						"info",
					);
					return;
				}
				ctx.ui.notify(formatConfigSummary(config), "info");
				return;
			}

			const first = tokens[0]?.toLowerCase() ?? "";
			const second = tokens[1]?.toLowerCase();

			if (first === "status") {
				ctx.ui.notify(formatConfigSummary(config), "info");
				return;
			}

			if (first === "floating") {
				config.splitPane = false;
				saveBtwConfig(config);
				ctx.ui.notify("pi-btw set to floating overlay (split right pane disabled).", "info");
				return;
			}

			if (first === "split") {
				const parsed = parseToggleWord(second);
				config.splitPane = parsed ?? true;
				saveBtwConfig(config);
				ctx.ui.notify(
					`pi-btw split right pane ${config.splitPane ? "enabled" : "disabled"}.`,
					"info",
				);
				return;
			}

			const directToggle = parseToggleWord(first);
			if (directToggle !== undefined) {
				config.splitPane = directToggle;
				saveBtwConfig(config);
				ctx.ui.notify(
					`pi-btw split right pane ${config.splitPane ? "enabled" : "disabled"}.`,
					"info",
				);
				return;
			}

			if (isSupportedMultiplexer(first)) {
				const parsed = parseToggleWord(second);
				if (parsed === undefined) {
					ctx.ui.notify(`Usage: /btw:config ${first} <on|off>`, "info");
					return;
				}
				config.multiplexers[first] = parsed;
				saveBtwConfig(config);
				ctx.ui.notify(
					`pi-btw multiplexer ${first} ${parsed ? "enabled" : "disabled"}.`,
					"info",
				);
				return;
			}

			ctx.ui.notify(
				"Usage: /btw:config [status | enable | disable | floating | split <on|off> | <rex|cmux|herdr|tmux> <on|off>]",
				"info",
			);
		},
	});
}
