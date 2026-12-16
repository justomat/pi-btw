import { getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	isKeyRelease,
	Key,
	Markdown,
	matchesKey,
	type TUI,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

export type BtwStatus =
	| { kind: "streaming" }
	| { kind: "done" }
	| { kind: "cancelled" }
	| { kind: "error"; message: string };

export interface BtwExchange {
	id: number;
	question: string;
	answer: string;
	modelLabel: string;
	status: BtwStatus;
	createdAt: number;
}

export type BtwOverlayResult =
	| { kind: "dismiss" }
	| { kind: "fork"; exchange: BtwExchange }
	| { kind: "clear" };

export interface BtwOverlayOptions {
	tui: TUI;
	theme: Theme;
	exchanges: readonly BtwExchange[];
	initialIndex: number;
	onAbort: () => void;
	onCopy: (text: string) => boolean;
	onDone: (result: BtwOverlayResult) => void;
}

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
const SPINNER_INTERVAL_MS = 80;
const COPY_FEEDBACK_MS = 1500;
const MIN_VIEWPORT_LINES = 4;

function padToWidth(line: string, width: number): string {
	const current = visibleWidth(line);
	if (current >= width) {
		return truncateToWidth(line, width, "");
	}
	return `${line}${" ".repeat(width - current)}`;
}

export class BtwOverlayComponent implements Component {
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly exchanges: readonly BtwExchange[];
	private readonly onAbort: () => void;
	private readonly onCopy: (text: string) => boolean;
	private readonly onDone: (result: BtwOverlayResult) => void;

	private currentIndex: number;
	private scrollOffset = 0;
	private autoFollow = true;
	private lastViewportHeight = MIN_VIEWPORT_LINES;
	private lastTotalBodyLines = 0;

	private spinnerIndex = 0;
	private spinnerTimer: ReturnType<typeof setInterval> | undefined;
	private copyFeedbackTimer: ReturnType<typeof setTimeout> | undefined;
	private copyFeedback: string | undefined;

	private markdown: Markdown;
	private renderedMarkdownKey = "";

	constructor(options: BtwOverlayOptions) {
		this.tui = options.tui;
		this.theme = options.theme;
		this.exchanges = options.exchanges;
		this.currentIndex = Math.max(0, Math.min(options.initialIndex, Math.max(0, options.exchanges.length - 1)));
		this.onAbort = options.onAbort;
		this.onCopy = options.onCopy;
		this.onDone = options.onDone;

		this.markdown = new Markdown("", 0, 0, getMarkdownTheme());
		this.syncSpinner();
	}

	private get activeExchange(): BtwExchange | undefined {
		return this.exchanges[this.currentIndex];
	}

	public update(): void {
		this.syncSpinner();
		this.tui.requestRender();
	}

	public invalidate(): void {
		this.markdown.invalidate();
		this.renderedMarkdownKey = "";
	}

	public dispose(): void {
		if (this.spinnerTimer) {
			clearInterval(this.spinnerTimer);
			this.spinnerTimer = undefined;
		}
		if (this.copyFeedbackTimer) {
			clearTimeout(this.copyFeedbackTimer);
			this.copyFeedbackTimer = undefined;
		}
	}

	private syncSpinner(): void {
		const isStreaming = this.activeExchange?.status.kind === "streaming";
		if (isStreaming && !this.spinnerTimer) {
			this.spinnerTimer = setInterval(() => {
				this.spinnerIndex = (this.spinnerIndex + 1) % SPINNER_FRAMES.length;
				this.tui.requestRender();
			}, SPINNER_INTERVAL_MS);
		} else if (!isStreaming && this.spinnerTimer) {
			clearInterval(this.spinnerTimer);
			this.spinnerTimer = undefined;
		}
	}

	private flashCopyFeedback(message: string): void {
		this.copyFeedback = message;
		if (this.copyFeedbackTimer) {
			clearTimeout(this.copyFeedbackTimer);
		}
		this.copyFeedbackTimer = setTimeout(() => {
			this.copyFeedback = undefined;
			this.copyFeedbackTimer = undefined;
			this.tui.requestRender();
		}, COPY_FEEDBACK_MS);
		this.tui.requestRender();
	}

	private get maxScrollOffset(): number {
		return Math.max(0, this.lastTotalBodyLines - this.lastViewportHeight);
	}

	private scrollBy(delta: number): void {
		const next = Math.max(0, Math.min(this.maxScrollOffset, this.scrollOffset + delta));
		this.scrollOffset = next;
		this.autoFollow = next >= this.maxScrollOffset;
		this.tui.requestRender();
	}

	private switchHistory(delta: number): void {
		if (this.exchanges.length <= 1) {
			return;
		}
		const nextIndex = Math.max(0, Math.min(this.exchanges.length - 1, this.currentIndex + delta));
		if (nextIndex === this.currentIndex) {
			return;
		}
		this.currentIndex = nextIndex;
		this.scrollOffset = 0;
		this.autoFollow = this.activeExchange?.status.kind === "streaming";
		this.renderedMarkdownKey = "";
		this.syncSpinner();
		this.tui.requestRender();
	}

	public handleInput(data: string): void {
		if (isKeyRelease(data)) {
			return;
		}

		const exchange = this.activeExchange;
		if (!exchange) {
			this.onDone({ kind: "dismiss" });
			return;
		}

		// Scrolling works in both streaming and settled states.
		if (matchesKey(data, Key.up) || data === "k") {
			this.scrollBy(-1);
			return;
		}
		if (matchesKey(data, Key.down) || data === "j") {
			this.scrollBy(1);
			return;
		}
		if (matchesKey(data, Key.pageUp)) {
			this.scrollBy(-Math.max(1, this.lastViewportHeight - 1));
			return;
		}
		if (matchesKey(data, Key.pageDown)) {
			this.scrollBy(Math.max(1, this.lastViewportHeight - 1));
			return;
		}
		if (matchesKey(data, Key.home) || data === "g") {
			this.scrollOffset = 0;
			this.autoFollow = false;
			this.tui.requestRender();
			return;
		}
		if (matchesKey(data, Key.end) || data === "G") {
			this.scrollOffset = this.maxScrollOffset;
			this.autoFollow = true;
			this.tui.requestRender();
			return;
		}

		if (exchange.status.kind === "streaming") {
			if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c"))) {
				this.onAbort();
			}
			return;
		}

		// Dismiss keys matching Claude Code /btw: Space, Enter, Escape (and Ctrl+C).
		if (
			matchesKey(data, Key.space) ||
			matchesKey(data, Key.enter) ||
			matchesKey(data, Key.escape) ||
			matchesKey(data, Key.ctrl("c"))
		) {
			this.onDone({ kind: "dismiss" });
			return;
		}

		// Copy raw Markdown answer.
		if (data === "c" || data === "C") {
			if (exchange.answer.trim().length === 0) {
				this.flashCopyFeedback("Nothing to copy");
				return;
			}
			const copied = this.onCopy(exchange.answer);
			this.flashCopyFeedback(copied ? "Copied Markdown to clipboard" : "Clipboard unavailable");
			return;
		}

		// Fork side question into main editor with full tool access.
		if (data === "f" || data === "F") {
			this.onDone({ kind: "fork", exchange });
			return;
		}

		// Browse session /btw history.
		if (matchesKey(data, Key.left) || data === "[") {
			this.switchHistory(-1);
			return;
		}
		if (matchesKey(data, Key.right) || data === "]") {
			this.switchHistory(1);
			return;
		}

		// Clear in-memory /btw history.
		if (data === "x" || data === "X") {
			this.onDone({ kind: "clear" });
			return;
		}
	}

	private renderStatusBadge(exchange: BtwExchange): string {
		const { theme } = this;
		switch (exchange.status.kind) {
			case "streaming": {
				const frame = SPINNER_FRAMES[this.spinnerIndex] ?? SPINNER_FRAMES[0];
				const label = exchange.answer.length > 0 ? "Streaming..." : "Thinking...";
				return theme.fg("accent", `${frame} ${label}`);
			}
			case "done":
				return theme.fg("success", "Done");
			case "cancelled":
				return theme.fg("warning", "Cancelled");
			case "error":
				return theme.fg("error", "Error");
			default: {
				const _exhaustive: never = exchange.status;
				return _exhaustive;
			}
		}
	}

	private renderBodyLines(exchange: BtwExchange, innerWidth: number): string[] {
		const { theme } = this;
		const lines: string[] = [];

		if (exchange.answer.length > 0) {
			const cacheKey = `${exchange.id}:${exchange.answer.length}:${exchange.answer.slice(-32)}`;
			if (cacheKey !== this.renderedMarkdownKey) {
				this.markdown.setText(exchange.answer);
				this.renderedMarkdownKey = cacheKey;
			}
			lines.push(...this.markdown.render(innerWidth));
		}

		if (exchange.status.kind === "streaming" && exchange.answer.length === 0) {
			lines.push(theme.fg("muted", "Waiting for response..."));
		}

		if (exchange.status.kind === "error") {
			if (lines.length > 0) {
				lines.push("");
			}
			const wrappedError = wrapTextWithAnsi(theme.fg("error", `Error: ${exchange.status.message}`), innerWidth);
			lines.push(...wrappedError);
		}

		if (exchange.status.kind === "cancelled" && exchange.answer.length === 0) {
			lines.push(theme.fg("warning", "Request cancelled before any output arrived."));
		}

		return lines.length > 0 ? lines : [theme.fg("muted", "(empty response)")];
	}

	private renderFooterText(exchange: BtwExchange, scrollLabel: string): string {
		const { theme } = this;
		if (this.copyFeedback) {
			return theme.fg("success", this.copyFeedback);
		}

		const parts: string[] =
			exchange.status.kind === "streaming"
				? ["Esc cancel", "↑↓ scroll"]
				: [
						"Space/Enter/Esc dismiss",
						"↑↓ scroll",
						"c copy",
						"f fork",
						...(this.exchanges.length > 1 ? ["←→ history"] : []),
						"x clear",
					];

		if (scrollLabel) {
			parts.push(scrollLabel);
		}

		return theme.fg("muted", parts.join(" · "));
	}

	public render(width: number): string[] {
		const safeWidth = Math.max(24, width);
		const innerWidth = safeWidth - 4; // "│ " + content + " │"
		const { theme } = this;
		const border = (text: string) => theme.fg("borderAccent", text);
		const ruleBorder = (text: string) => theme.fg("borderMuted", text);

		const exchange = this.activeExchange;
		if (!exchange) {
			return [];
		}

		// Header: ╭─ /btw · model [1/3] ────────── Status ─╮
		const titleParts = [theme.bold(theme.fg("accent", "/btw"))];
		if (exchange.modelLabel) {
			titleParts.push(theme.fg("muted", exchange.modelLabel));
		}
		if (this.exchanges.length > 1) {
			titleParts.push(theme.fg("dim", `[${this.currentIndex + 1}/${this.exchanges.length}]`));
		}
		const leftTitle = ` ${titleParts.join(theme.fg("dim", " · "))} `;
		const rightStatus = ` ${this.renderStatusBadge(exchange)} `;
		const topFillWidth = Math.max(
			1,
			safeWidth - 2 - visibleWidth(leftTitle) - visibleWidth(rightStatus),
		);
		const topLine =
			border("╭") +
			truncateToWidth(leftTitle, Math.max(1, safeWidth - 2 - visibleWidth(rightStatus) - 1), "…") +
			border("─".repeat(topFillWidth)) +
			rightStatus +
			border("╮");

		// Question block (max 4 lines so long questions don't crowd out the answer)
		const questionPrefix = theme.fg("accent", "> ");
		const wrappedQuestion = wrapTextWithAnsi(
			`${questionPrefix}${theme.fg("userMessageText", exchange.question)}`,
			innerWidth,
		);
		const maxQuestionLines = 4;
		const questionLines =
			wrappedQuestion.length > maxQuestionLines
				? [
						...wrappedQuestion.slice(0, maxQuestionLines - 1),
						truncateToWidth(wrappedQuestion[maxQuestionLines - 1] ?? "", innerWidth, "…"),
					]
				: wrappedQuestion;

		// Body lines & viewport height clamping
		const bodyLines = this.renderBodyLines(exchange, innerWidth);
		this.lastTotalBodyLines = bodyLines.length;

		const maxOverlayRows = Math.max(12, Math.floor(this.tui.terminal.rows * 0.78));
		// Chrome rows: top border (1) + question lines + divider (1) + divider (1) + footer (1) + bottom border (1)
		const chromeRows = 5 + questionLines.length;
		const maxViewport = Math.max(MIN_VIEWPORT_LINES, maxOverlayRows - chromeRows);
		const viewportHeight = Math.min(maxViewport, Math.max(MIN_VIEWPORT_LINES, bodyLines.length));
		this.lastViewportHeight = viewportHeight;

		const maxOffset = Math.max(0, bodyLines.length - viewportHeight);
		if (this.autoFollow) {
			this.scrollOffset = maxOffset;
		} else {
			this.scrollOffset = Math.max(0, Math.min(maxOffset, this.scrollOffset));
		}

		const visibleBody = bodyLines.slice(this.scrollOffset, this.scrollOffset + viewportHeight);
		while (visibleBody.length < viewportHeight) {
			visibleBody.push("");
		}

		const scrollLabel =
			bodyLines.length > viewportHeight
				? `${this.scrollOffset + 1}-${Math.min(bodyLines.length, this.scrollOffset + viewportHeight)}/${bodyLines.length}`
				: "";

		const dividerLine = border("│") + ruleBorder("─".repeat(safeWidth - 2)) + border("│");
		const frameRow = (content: string) =>
			`${border("│")} ${padToWidth(content, innerWidth)} ${border("│")}`;

		const footerLine = frameRow(truncateToWidth(this.renderFooterText(exchange, scrollLabel), innerWidth, "…"));
		const bottomLine = border(`╰${"─".repeat(safeWidth - 2)}╯`);

		return [
			topLine,
			...questionLines.map(frameRow),
			dividerLine,
			...visibleBody.map(frameRow),
			dividerLine,
			footerLine,
			bottomLine,
		];
	}
}
