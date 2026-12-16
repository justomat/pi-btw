#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const stateFilePath = process.argv[2];
const actionFilePath = process.argv[3];

if (!stateFilePath || !actionFilePath) {
	process.stderr.write("Usage: btw-pane-viewer.mjs <stateFilePath> <actionFilePath>\n");
	process.exit(1);
}

const pidFilePath = join(dirname(stateFilePath), "viewer.pid");
const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

const ANSI = {
	reset: "\x1b[0m",
	bold: "\x1b[1m",
	dim: "\x1b[2m",
	cyan: "\x1b[36m",
	green: "\x1b[32m",
	yellow: "\x1b[33m",
	red: "\x1b[31m",
	gray: "\x1b[90m",
	white: "\x1b[97m",
};

let state = { version: 1, activeIndex: 0, exchanges: [], updatedAt: 0 };
let currentIndex = 0;
let lastUpdatedAt = 0;
let scrollOffset = 0;
let autoFollow = true;
let spinnerIndex = 0;
let copyFeedback = "";
let copyFeedbackTimer;
let lastViewportHeight = 10;
let lastTotalBodyLines = 0;
let exiting = false;

function writePidFile() {
	try {
		writeFileSync(pidFilePath, `${process.pid}\n`, "utf8");
	} catch {
		// Best effort.
	}
}

function removePidFile() {
	try {
		if (existsSync(pidFilePath)) {
			const current = readFileSync(pidFilePath, "utf8").trim();
			if (current === String(process.pid)) {
				rmSync(pidFilePath, { force: true });
			}
		}
	} catch {
		// Ignore.
	}
}

function sendAction(payload) {
	try {
		const tmp = `${actionFilePath}.tmp`;
		writeFileSync(tmp, JSON.stringify({ ...payload, nonce: randomUUID() }), "utf8");
		renameSync(tmp, actionFilePath);
	} catch {
		// Ignore IPC write failure on shutdown.
	}
}

function copyToClipboard(text) {
	let copied = false;
	const commands =
		process.platform === "darwin"
			? [{ cmd: "pbcopy", args: [] }]
			: process.platform === "win32"
				? [{ cmd: "clip.exe", args: [] }]
				: [
						{ cmd: "wl-copy", args: [] },
						{ cmd: "xclip", args: ["-selection", "clipboard"] },
						{ cmd: "xsel", args: ["--clipboard", "--input"] },
					];

	for (const candidate of commands) {
		try {
			const res = spawnSync(candidate.cmd, candidate.args, {
				input: text,
				encoding: "utf8",
				timeout: 1500,
				stdio: ["pipe", "ignore", "ignore"],
			});
			if (!res.error && res.status === 0) {
				copied = true;
				break;
			}
		} catch {
			// Try next.
		}
	}

	if (process.stdout.isTTY) {
		try {
			const encoded = Buffer.from(text, "utf8").toString("base64");
			process.stdout.write(`\x1b]52;c;${encoded}\x07`);
			copied = true;
		} catch {
			// Ignore.
		}
	}

	return copied;
}

function stripAnsi(text) {
	return text.replace(/\x1b\[[0-9;]*m/g, "");
}

function wrapPlainLine(text, width) {
	if (width <= 4) {
		return [text.slice(0, Math.max(1, width))];
	}
	if (text.length <= width) {
		return [text];
	}
	const out = [];
	let remaining = text;
	while (remaining.length > width) {
		let splitAt = remaining.lastIndexOf(" ", width);
		if (splitAt <= 0) {
			splitAt = width;
		}
		out.push(remaining.slice(0, splitAt).trimEnd());
		remaining = remaining.slice(splitAt).trimStart();
	}
	if (remaining.length > 0) {
		out.push(remaining);
	}
	return out;
}

function formatMarkdownLines(markdown, width) {
	const rawLines = markdown.replace(/\r\n/g, "\n").split("\n");
	const output = [];
	let inCodeBlock = false;

	for (const line of rawLines) {
		if (line.trimStart().startsWith("```")) {
			inCodeBlock = !inCodeBlock;
			output.push(`${ANSI.gray}${"─".repeat(Math.min(width, 40))}${ANSI.reset}`);
			continue;
		}

		if (inCodeBlock) {
			for (const wrapped of wrapPlainLine(line, Math.max(8, width - 2))) {
				output.push(`  ${ANSI.cyan}${wrapped}${ANSI.reset}`);
			}
			continue;
		}

		const headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
		if (headingMatch) {
			for (const wrapped of wrapPlainLine(headingMatch[2], width)) {
				output.push(`${ANSI.bold}${ANSI.cyan}${wrapped}${ANSI.reset}`);
			}
			continue;
		}

		if (line.trim().length === 0) {
			output.push("");
			continue;
		}

		for (const wrapped of wrapPlainLine(line, width)) {
			const styled = wrapped
				.replace(/\*\*([^*]+)\*\*/g, `${ANSI.bold}$1${ANSI.reset}`)
				.replace(/`([^`]+)`/g, `${ANSI.cyan}$1${ANSI.reset}`);
			output.push(styled);
		}
	}

	return output;
}

function getActiveExchange() {
	return state.exchanges[currentIndex];
}

function loadState() {
	if (!existsSync(stateFilePath)) {
		return false;
	}
	try {
		const raw = readFileSync(stateFilePath, "utf8");
		const parsed = JSON.parse(raw);
		if (!parsed || !Array.isArray(parsed.exchanges)) {
			return false;
		}
		const prevCount = state.exchanges.length;
		const changed = parsed.updatedAt !== lastUpdatedAt;
		state = parsed;
		lastUpdatedAt = parsed.updatedAt ?? 0;

		if (parsed.exchanges.length === 0) {
			currentIndex = 0;
		} else if (parsed.exchanges.length !== prevCount || currentIndex >= parsed.exchanges.length) {
			currentIndex = Math.max(0, Math.min(parsed.activeIndex ?? parsed.exchanges.length - 1, parsed.exchanges.length - 1));
			if (parsed.exchanges[currentIndex]?.status?.kind === "streaming") {
				autoFollow = true;
			}
		}
		return changed;
	} catch {
		return false;
	}
}

function renderStatus(exchange) {
	const status = exchange.status;
	if (!status || status.kind === "streaming") {
		const frame = SPINNER_FRAMES[spinnerIndex % SPINNER_FRAMES.length];
		const label = exchange.answer?.length > 0 ? "Streaming..." : "Thinking...";
		return `${ANSI.cyan}${frame} ${label}${ANSI.reset}`;
	}
	if (status.kind === "done") {
		return `${ANSI.green}Done${ANSI.reset}`;
	}
	if (status.kind === "cancelled") {
		return `${ANSI.yellow}Cancelled${ANSI.reset}`;
	}
	return `${ANSI.red}Error${ANSI.reset}`;
}

function render() {
	if (exiting) {
		return;
	}
	const cols = Math.max(30, process.stdout.columns || 80);
	const rows = Math.max(10, process.stdout.rows || 24);
	const innerWidth = Math.max(20, cols - 2);
	const exchange = getActiveExchange();

	const lines = [];
	if (!exchange) {
		lines.push(`${ANSI.bold}${ANSI.cyan}/btw${ANSI.reset} ${ANSI.gray}(no exchanges)${ANSI.reset}`);
		lines.push("");
		lines.push(`${ANSI.gray}Press Space, Enter, or Esc to close.${ANSI.reset}`);
	} else {
		const historyTag =
			state.exchanges.length > 1 ? ` ${ANSI.gray}[${currentIndex + 1}/${state.exchanges.length}]${ANSI.reset}` : "";
		const modelTag = exchange.modelLabel ? ` ${ANSI.gray}· ${exchange.modelLabel}${ANSI.reset}` : "";
		const left = `${ANSI.bold}${ANSI.cyan}/btw${ANSI.reset}${modelTag}${historyTag}`;
		const right = renderStatus(exchange);
		const gap = Math.max(1, innerWidth - stripAnsi(left).length - stripAnsi(right).length);
		lines.push(` ${left}${" ".repeat(gap)}${right}`);
		lines.push(` ${ANSI.gray}${"─".repeat(innerWidth)}${ANSI.reset}`);

		const qLines = wrapPlainLine(exchange.question ?? "", Math.max(10, innerWidth - 2)).slice(0, 4);
		for (const qLine of qLines) {
			lines.push(` ${ANSI.cyan}>${ANSI.reset} ${ANSI.white}${qLine}${ANSI.reset}`);
		}
		lines.push(` ${ANSI.gray}${"─".repeat(innerWidth)}${ANSI.reset}`);

		const bodyLines = [];
		if (exchange.answer && exchange.answer.length > 0) {
			bodyLines.push(...formatMarkdownLines(exchange.answer, innerWidth));
		} else if (exchange.status?.kind === "streaming") {
			bodyLines.push(`${ANSI.gray}Waiting for response...${ANSI.reset}`);
		} else if (exchange.status?.kind === "cancelled") {
			bodyLines.push(`${ANSI.yellow}Request cancelled before any output arrived.${ANSI.reset}`);
		}

		if (exchange.status?.kind === "error") {
			if (bodyLines.length > 0) {
				bodyLines.push("");
			}
			for (const errLine of wrapPlainLine(`Error: ${exchange.status.message ?? "Unknown error"}`, innerWidth)) {
				bodyLines.push(`${ANSI.red}${errLine}${ANSI.reset}`);
			}
		}

		if (bodyLines.length === 0) {
			bodyLines.push(`${ANSI.gray}(empty response)${ANSI.reset}`);
		}

		lastTotalBodyLines = bodyLines.length;
		const chromeRows = 2 + qLines.length + 1 + 2; // header+rule + question + rule + rule+footer
		const viewportHeight = Math.max(3, rows - chromeRows);
		lastViewportHeight = viewportHeight;

		const maxOffset = Math.max(0, bodyLines.length - viewportHeight);
		if (autoFollow) {
			scrollOffset = maxOffset;
		} else {
			scrollOffset = Math.max(0, Math.min(maxOffset, scrollOffset));
		}

		const visible = bodyLines.slice(scrollOffset, scrollOffset + viewportHeight);
		while (visible.length < viewportHeight) {
			visible.push("");
		}
		for (const bLine of visible) {
			lines.push(` ${bLine}`);
		}

		const scrollInfo =
			bodyLines.length > viewportHeight
				? `${scrollOffset + 1}-${Math.min(bodyLines.length, scrollOffset + viewportHeight)}/${bodyLines.length}`
				: "";

		let footer;
		if (copyFeedback) {
			footer = `${ANSI.green}${copyFeedback}${ANSI.reset}`;
		} else {
			const hints =
				exchange.status?.kind === "streaming"
					? ["Esc cancel", "↑↓ scroll"]
					: [
							"Space/Enter/Esc close",
							"↑↓ scroll",
							"c copy",
							"f fork",
							...(state.exchanges.length > 1 ? ["←→ history"] : []),
							"x clear",
						];
			if (scrollInfo) {
				hints.push(scrollInfo);
			}
			footer = `${ANSI.gray}${hints.join(" · ").slice(0, innerWidth)}${ANSI.reset}`;
		}

		lines.push(` ${ANSI.gray}${"─".repeat(innerWidth)}${ANSI.reset}`);
		lines.push(` ${footer}`);
	}

	process.stdout.write(`\x1b[2J\x1b[H${lines.join("\n")}`);
}

function cleanupAndExit(code = 0) {
	if (exiting) {
		return;
	}
	exiting = true;
	clearInterval(pollTimer);
	clearInterval(spinnerTimer);
	if (copyFeedbackTimer) {
		clearTimeout(copyFeedbackTimer);
	}
	removePidFile();
	if (process.stdin.isTTY) {
		try {
			process.stdin.setRawMode(false);
		} catch {
			// Ignore.
		}
	}
	process.stdout.write("\x1b[?25h\x1b[?1049l");
	process.exit(code);
}

function scrollBy(delta) {
	const maxOffset = Math.max(0, lastTotalBodyLines - lastViewportHeight);
	scrollOffset = Math.max(0, Math.min(maxOffset, scrollOffset + delta));
	autoFollow = scrollOffset >= maxOffset;
	render();
}

function switchHistory(delta) {
	if (state.exchanges.length <= 1) {
		return;
	}
	const next = Math.max(0, Math.min(state.exchanges.length - 1, currentIndex + delta));
	if (next !== currentIndex) {
		currentIndex = next;
		scrollOffset = 0;
		autoFollow = getActiveExchange()?.status?.kind === "streaming";
		render();
	}
}

function flashCopy(message) {
	copyFeedback = message;
	if (copyFeedbackTimer) {
		clearTimeout(copyFeedbackTimer);
	}
	copyFeedbackTimer = setTimeout(() => {
		copyFeedback = "";
		render();
	}, 1500);
	render();
}

function handleKey(data) {
	const exchange = getActiveExchange();

	// Scroll keys
	if (data === "\x1b[A" || data === "k") {
		scrollBy(-1);
		return;
	}
	if (data === "\x1b[B" || data === "j") {
		scrollBy(1);
		return;
	}
	if (data === "\x1b[5~") {
		scrollBy(-Math.max(1, lastViewportHeight - 1));
		return;
	}
	if (data === "\x1b[6~") {
		scrollBy(Math.max(1, lastViewportHeight - 1));
		return;
	}
	if (data === "\x1b[H" || data === "g") {
		scrollOffset = 0;
		autoFollow = false;
		render();
		return;
	}
	if (data === "\x1b[F" || data === "G") {
		scrollOffset = Math.max(0, lastTotalBodyLines - lastViewportHeight);
		autoFollow = true;
		render();
		return;
	}

	if (!exchange) {
		if (data === " " || data === "\r" || data === "\n" || data === "\x1b" || data === "\x03") {
			cleanupAndExit(0);
		}
		return;
	}

	if (exchange.status?.kind === "streaming") {
		if (data === "\x1b" || data === "\x03") {
			sendAction({ kind: "abort" });
		}
		return;
	}

	// Settled state controls
	if (data === " " || data === "\r" || data === "\n" || data === "\x1b" || data === "\x03") {
		cleanupAndExit(0);
		return;
	}
	if (data === "c" || data === "C") {
		if (!exchange.answer || exchange.answer.trim().length === 0) {
			flashCopy("Nothing to copy");
			return;
		}
		const ok = copyToClipboard(exchange.answer);
		flashCopy(ok ? "Copied Markdown to clipboard" : "Clipboard unavailable");
		return;
	}
	if (data === "f" || data === "F") {
		sendAction({ kind: "fork", exchangeId: exchange.id });
		cleanupAndExit(0);
		return;
	}
	if (data === "\x1b[D" || data === "[") {
		switchHistory(-1);
		return;
	}
	if (data === "\x1b[C" || data === "]") {
		switchHistory(1);
		return;
	}
	if (data === "x" || data === "X") {
		sendAction({ kind: "clear" });
		cleanupAndExit(0);
	}
}

writePidFile();
loadState();

process.stdout.write("\x1b[?1049h\x1b[?25l");
if (process.stdin.isTTY) {
	process.stdin.setRawMode(true);
}
process.stdin.resume();
process.stdin.setEncoding("utf8");
process.stdin.on("data", handleKey);
process.stdout.on("resize", render);
process.on("SIGINT", () => cleanupAndExit(0));
process.on("SIGTERM", () => cleanupAndExit(0));

const pollTimer = setInterval(() => {
	if (loadState()) {
		render();
	}
}, 50);

const spinnerTimer = setInterval(() => {
	if (getActiveExchange()?.status?.kind === "streaming") {
		spinnerIndex = (spinnerIndex + 1) % SPINNER_FRAMES.length;
		render();
	}
}, 80);

render();
