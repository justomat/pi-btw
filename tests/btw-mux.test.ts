import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseBtwArgs } from "../extensions/btw.ts";
import {
	DEFAULT_BTW_CONFIG,
	loadBtwConfig,
	normalizeBtwConfig,
	saveBtwConfig,
} from "../extensions/btw-config.ts";
import {
	type CommandRunner,
	detectMultiplexer,
	launchSplitRightPane,
	shellQuote,
} from "../extensions/btw-mux.ts";

describe("btw-config", () => {
	it("loads defaults when config file does not exist and persists round-trip changes", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-btw-cfg-"));
		try {
			const cfgPath = join(dir, "pi-btw.json");
			expect(loadBtwConfig(cfgPath, {})).toEqual(DEFAULT_BTW_CONFIG);

			saveBtwConfig(
				{
					splitPane: true,
					multiplexers: { rex: true, cmux: false, herdr: true, tmux: false },
				},
				cfgPath,
			);

			expect(loadBtwConfig(cfgPath, {})).toEqual({
				splitPane: true,
				multiplexers: { rex: true, cmux: false, herdr: true, tmux: false },
			});

			// Env override takes precedence over file setting
			expect(loadBtwConfig(cfgPath, { PI_BTW_SPLIT_PANE: "0" }).splitPane).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("normalizes malformed values safely", () => {
		expect(normalizeBtwConfig({ splitPane: "yes", multiplexers: { rex: false, bogus: true } })).toEqual({
			splitPane: false,
			multiplexers: { rex: false, cmux: true, herdr: true, tmux: true },
		});
	});
});

describe("detectMultiplexer", () => {
	it("detects rex, cmux, herdr, and tmux from environment variables", () => {
		expect(detectMultiplexer({ REX_BLOCK: "blk-1" })).toBe("rex");
		expect(detectMultiplexer({ CMUX_SURFACE_ID: "surface:4" })).toBe("cmux");
		expect(detectMultiplexer({ HERDR_ENV: "1" })).toBe("herdr");
		expect(detectMultiplexer({ TMUX: "/tmp/tmux-1000/default,123,0" })).toBe("tmux");
		expect(detectMultiplexer({})).toBeUndefined();
	});

	it("skips disabled multiplexers and falls through to the next enabled one", () => {
		const env = { REX_BLOCK: "blk-1", TMUX: "/tmp/tmux-1000/default,123,0" };
		expect(
			detectMultiplexer(env, {
				multiplexers: { rex: false, cmux: true, herdr: true, tmux: true },
			}),
		).toBe("tmux");
	});
});

describe("launchSplitRightPane", () => {
	const baseOpts = {
		viewerScriptPath: "/opt/pi-btw/btw-pane-viewer.mjs",
		stateFilePath: "/tmp/state.json",
		actionFilePath: "/tmp/action.json",
		nodeExecPath: "/usr/bin/node",
	};

	it("launches rex split right with REX_BLOCK anchor", () => {
		const run = vi.fn<CommandRunner>(() => ({ status: 0, stdout: "{}", stderr: "" }));
		const res = launchSplitRightPane({
			...baseOpts,
			multiplexer: "rex",
			env: { REX_BLOCK: "sess:blk-42" },
			runCommand: run,
		});

		expect(res.ok).toBe(true);
		expect(run).toHaveBeenCalledWith("rex", [
			"split",
			"--split=right",
			"--ratio=45",
			"--shell=none",
			"--label=btw",
			"--json",
			"-b",
			"sess:blk-42",
			"--",
			"/usr/bin/node",
			"/opt/pi-btw/btw-pane-viewer.mjs",
			"/tmp/state.json",
			"/tmp/action.json",
		]);
	});

	it("launches cmux new-split right with exec command", () => {
		const run = vi.fn<CommandRunner>(() => ({ status: 0, stdout: "", stderr: "" }));
		const res = launchSplitRightPane({
			...baseOpts,
			multiplexer: "cmux",
			runCommand: run,
		});

		expect(res.ok).toBe(true);
		expect(run).toHaveBeenCalledWith("cmux", [
			"new-split",
			"right",
			"--command",
			"exec '/usr/bin/node' '/opt/pi-btw/btw-pane-viewer.mjs' '/tmp/state.json' '/tmp/action.json'",
		]);
	});

	it("launches herdr two-step split + run using parsed pane_id", () => {
		const run = vi
			.fn<CommandRunner>()
			.mockReturnValueOnce({
				status: 0,
				stdout: JSON.stringify({ result: { pane: { pane_id: "w1:p9" } } }),
				stderr: "",
			})
			.mockReturnValueOnce({ status: 0, stdout: "", stderr: "" });

		const res = launchSplitRightPane({
			...baseOpts,
			multiplexer: "herdr",
			runCommand: run,
		});

		expect(res).toEqual({ ok: true, multiplexer: "herdr", paneId: "w1:p9" });
		expect(run).toHaveBeenNthCalledWith(1, "herdr", [
			"pane",
			"split",
			"--current",
			"--direction",
			"right",
			"--ratio",
			"0.45",
			"--focus",
		]);
		expect(run).toHaveBeenNthCalledWith(2, "herdr", [
			"pane",
			"run",
			"w1:p9",
			"exec '/usr/bin/node' '/opt/pi-btw/btw-pane-viewer.mjs' '/tmp/state.json' '/tmp/action.json'",
		]);
	});

	it("launches tmux split-window -h", () => {
		const run = vi.fn<CommandRunner>(() => ({ status: 0, stdout: "", stderr: "" }));
		const res = launchSplitRightPane({
			...baseOpts,
			multiplexer: "tmux",
			runCommand: run,
		});

		expect(res.ok).toBe(true);
		expect(run).toHaveBeenCalledWith("tmux", [
			"split-window",
			"-h",
			"-l",
			"45%",
			"/usr/bin/node",
			"/opt/pi-btw/btw-pane-viewer.mjs",
			"/tmp/state.json",
			"/tmp/action.json",
		]);
	});

	it("escapes single quotes in shellQuote", () => {
		expect(shellQuote("/tmp/it's/file.json")).toBe("'/tmp/it'\\''s/file.json'");
	});
});

describe("parseBtwArgs", () => {
	it("parses --split and --floating overrides", () => {
		expect(parseBtwArgs("--split what port?")).toEqual({ modeOverride: "split", question: "what port?" });
		expect(parseBtwArgs("--floating what port?")).toEqual({ modeOverride: "floating", question: "what port?" });
		expect(parseBtwArgs("--split")).toEqual({ modeOverride: "split", question: "" });
		expect(parseBtwArgs("regular question")).toEqual({ modeOverride: "auto", question: "regular question" });
	});
});
