import { initTheme, type Theme } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { type BtwExchange, BtwOverlayComponent, type BtwOverlayResult } from "../extensions/btw-overlay.ts";

const fakeTheme = {
	fg: (_color: string, text: string) => text,
	bg: (_color: string, text: string) => text,
	bold: (text: string) => text,
	italic: (text: string) => text,
	underline: (text: string) => text,
	inverse: (text: string) => text,
	strikethrough: (text: string) => text,
} as unknown as Theme;

function createFakeTui(rows = 24): { tui: TUI; requestRender: ReturnType<typeof vi.fn> } {
	const requestRender = vi.fn();
	const tui = {
		terminal: { rows, columns: 100 },
		requestRender,
	} as unknown as TUI;
	return { tui, requestRender };
}

function makeExchange(overrides: Partial<BtwExchange> = {}): BtwExchange {
	return {
		id: 1,
		question: "What port does the server use?",
		answer: "It listens on port **8080**.",
		modelLabel: "anthropic/claude-sonnet-4-5",
		status: { kind: "done" },
		createdAt: 1000,
		...overrides,
	};
}

describe("BtwOverlayComponent", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	it("dismisses on Space, Enter, and Escape once settled", () => {
		for (const key of [" ", "\r", "\x1b"]) {
			const { tui } = createFakeTui();
			const onDone = vi.fn<(result: BtwOverlayResult) => void>();
			const component = new BtwOverlayComponent({
				tui,
				theme: fakeTheme,
				exchanges: [makeExchange()],
				initialIndex: 0,
				onAbort: vi.fn(),
				onCopy: vi.fn(() => true),
				onDone,
			});

			component.render(80);
			component.handleInput(key);
			expect(onDone).toHaveBeenCalledWith({ kind: "dismiss" });
			component.dispose();
		}
	});

	it("aborts on Escape while streaming and ignores Space/Enter while streaming", () => {
		const { tui } = createFakeTui();
		const onAbort = vi.fn();
		const onDone = vi.fn<(result: BtwOverlayResult) => void>();
		const exchange = makeExchange({ status: { kind: "streaming" }, answer: "Partial..." });

		const component = new BtwOverlayComponent({
			tui,
			theme: fakeTheme,
			exchanges: [exchange],
			initialIndex: 0,
			onAbort,
			onCopy: vi.fn(() => true),
			onDone,
		});

		component.render(80);
		component.handleInput(" ");
		component.handleInput("\r");
		expect(onDone).not.toHaveBeenCalled();
		expect(onAbort).not.toHaveBeenCalled();

		component.handleInput("\x1b");
		expect(onAbort).toHaveBeenCalledTimes(1);
		expect(onDone).not.toHaveBeenCalled();

		component.dispose();
	});

	it("supports copy (c), fork (f), history navigation (←/→), and clear (x)", () => {
		const { tui } = createFakeTui();
		const onCopy = vi.fn(() => true);
		const onDone = vi.fn<(result: BtwOverlayResult) => void>();
		const exchanges = [
			makeExchange({ id: 1, question: "First Q", answer: "First A" }),
			makeExchange({ id: 2, question: "Second Q", answer: "Second A" }),
		];

		const component = new BtwOverlayComponent({
			tui,
			theme: fakeTheme,
			exchanges,
			initialIndex: 1,
			onAbort: vi.fn(),
			onCopy,
			onDone,
		});

		// Navigate back to first exchange
		component.handleInput("\x1b[D"); // Left arrow
		const rendered = component.render(80).join("\n");
		expect(rendered).toContain("[1/2]");
		expect(rendered).toContain("First Q");

		// Copy first answer
		component.handleInput("c");
		expect(onCopy).toHaveBeenCalledWith("First A");

		// Navigate forward to second exchange
		component.handleInput("\x1b[C"); // Right arrow
		expect(component.render(80).join("\n")).toContain("[2/2]");

		// Fork second exchange
		component.handleInput("f");
		expect(onDone).toHaveBeenLastCalledWith({ kind: "fork", exchange: exchanges[1] });

		// Clear history
		component.handleInput("x");
		expect(onDone).toHaveBeenLastCalledWith({ kind: "clear" });

		component.dispose();
	});

	it("clamps viewport and scrolls long answers cleanly", () => {
		const { tui } = createFakeTui(18);
		const longAnswer = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of the answer`).join("\n\n");
		const component = new BtwOverlayComponent({
			tui,
			theme: fakeTheme,
			exchanges: [makeExchange({ answer: longAnswer })],
			initialIndex: 0,
			onAbort: vi.fn(),
			onCopy: vi.fn(() => true),
			onDone: vi.fn(),
		});

		const initialLines = component.render(80);
		expect(initialLines.length).toBeLessThanOrEqual(16);

		// Jump to top and scroll down
		component.handleInput("g");
		const topRender = component.render(80).join("\n");
		expect(topRender).toContain("Line 1");

		component.handleInput("G");
		const bottomRender = component.render(80).join("\n");
		expect(bottomRender).toContain("Line 40");

		component.dispose();
	});
});
