import { spawnSync } from "node:child_process";
import type { BtwConfig, SupportedMultiplexer } from "./btw-config.ts";

export interface SplitPaneLaunchResult {
	ok: boolean;
	multiplexer?: SupportedMultiplexer;
	paneId?: string;
	error?: string;
}

export interface CommandRunnerResult {
	status: number | null;
	stdout: string;
	stderr: string;
	error?: Error;
}

export type CommandRunner = (command: string, args: string[]) => CommandRunnerResult;

const defaultCommandRunner: CommandRunner = (command, args) => {
	const result = spawnSync(command, args, {
		encoding: "utf8",
		timeout: 5000,
		stdio: ["ignore", "pipe", "pipe"],
	});
	return {
		status: result.status,
		stdout: result.stdout ?? "",
		stderr: result.stderr ?? "",
		error: result.error,
	};
};

/**
 * Detect which supported multiplexer is hosting the current process.
 */
export function detectMultiplexer(
	env: NodeJS.ProcessEnv = process.env,
	config?: Pick<BtwConfig, "multiplexers">,
): SupportedMultiplexer | undefined {
	const allowed = (mux: SupportedMultiplexer): boolean =>
		config ? config.multiplexers[mux] : true;

	if (allowed("rex") && Boolean(env.REX_BLOCK?.trim())) {
		return "rex";
	}
	if (allowed("cmux") && Boolean(env.CMUX_SURFACE_ID?.trim() || env.CMUX_SOCKET_PATH?.trim())) {
		return "cmux";
	}
	if (
		allowed("herdr") &&
		(env.HERDR_ENV === "1" || Boolean(env.HERDR_PANE_ID?.trim() || env.HERDR_SOCKET_PATH?.trim()))
	) {
		return "herdr";
	}
	if (allowed("tmux") && Boolean(env.TMUX?.trim())) {
		return "tmux";
	}

	return undefined;
}

export function shellQuote(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

function parseHerdrPaneId(stdout: string): string | undefined {
	try {
		const parsed: unknown = JSON.parse(stdout);
		if (typeof parsed !== "object" || parsed === null) {
			return undefined;
		}
		const record = parsed as Record<string, unknown>;
		const result = record.result;
		if (typeof result === "object" && result !== null) {
			const pane = (result as Record<string, unknown>).pane;
			if (typeof pane === "object" && pane !== null) {
				const paneId = (pane as Record<string, unknown>).pane_id;
				if (typeof paneId === "string" && paneId.length > 0) {
					return paneId;
				}
			}
		}
		const directPaneId = record.pane_id;
		if (typeof directPaneId === "string" && directPaneId.length > 0) {
			return directPaneId;
		}
	} catch {
		return undefined;
	}
	return undefined;
}

export interface LaunchSplitPaneOptions {
	multiplexer: SupportedMultiplexer;
	viewerScriptPath: string;
	stateFilePath: string;
	actionFilePath: string;
	nodeExecPath?: string;
	env?: NodeJS.ProcessEnv;
	runCommand?: CommandRunner;
}

export function launchSplitRightPane(options: LaunchSplitPaneOptions): SplitPaneLaunchResult {
	const run = options.runCommand ?? defaultCommandRunner;
	const env = options.env ?? process.env;
	const nodeBin = options.nodeExecPath ?? process.execPath;
	const viewerArgs = [options.viewerScriptPath, options.stateFilePath, options.actionFilePath];
	const shellExecCommand = `exec ${[nodeBin, ...viewerArgs].map(shellQuote).join(" ")}`;

	switch (options.multiplexer) {
		case "rex": {
			const args = ["split", "--split=right", "--ratio=45", "--shell=none", "--label=btw", "--json"];
			if (env.REX_BLOCK?.trim()) {
				args.push("-b", env.REX_BLOCK.trim());
			}
			args.push("--", nodeBin, ...viewerArgs);

			const res = run("rex", args);
			if (res.error || res.status !== 0) {
				return {
					ok: false,
					multiplexer: "rex",
					error: res.error?.message ?? (res.stderr.trim() || `rex split exited with code ${res.status}`),
				};
			}
			return { ok: true, multiplexer: "rex" };
		}

		case "cmux": {
			const res = run("cmux", ["new-split", "right", "--command", shellExecCommand]);
			if (res.error || res.status !== 0) {
				return {
					ok: false,
					multiplexer: "cmux",
					error: res.error?.message ?? (res.stderr.trim() || `cmux new-split exited with code ${res.status}`),
				};
			}
			return { ok: true, multiplexer: "cmux" };
		}

		case "herdr": {
			const splitArgs = ["pane", "split", "--current", "--direction", "right", "--ratio", "0.45", "--focus"];
			const splitRes = run("herdr", splitArgs);
			if (splitRes.error || splitRes.status !== 0) {
				return {
					ok: false,
					multiplexer: "herdr",
					error:
						splitRes.error?.message ??
						(splitRes.stderr.trim() || `herdr pane split exited with code ${splitRes.status}`),
				};
			}

			const paneId = parseHerdrPaneId(splitRes.stdout);
			if (!paneId) {
				return {
					ok: false,
					multiplexer: "herdr",
					error: "herdr pane split succeeded but did not return a pane_id.",
				};
			}

			const runRes = run("herdr", ["pane", "run", paneId, shellExecCommand]);
			if (runRes.error || runRes.status !== 0) {
				return {
					ok: false,
					multiplexer: "herdr",
					paneId,
					error:
						runRes.error?.message ??
						(runRes.stderr.trim() || `herdr pane run exited with code ${runRes.status}`),
				};
			}
			return { ok: true, multiplexer: "herdr", paneId };
		}

		case "tmux": {
			const res = run("tmux", ["split-window", "-h", "-l", "45%", nodeBin, ...viewerArgs]);
			if (res.error || res.status !== 0) {
				return {
					ok: false,
					multiplexer: "tmux",
					error:
						res.error?.message ??
						(res.stderr.trim() || `tmux split-window exited with code ${res.status}`),
				};
			}
			return { ok: true, multiplexer: "tmux" };
		}

		default: {
			const _exhaustive: never = options.multiplexer;
			return _exhaustive;
		}
	}
}
