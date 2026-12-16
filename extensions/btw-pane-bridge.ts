import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BtwExchange } from "./btw-overlay.ts";

export type PaneViewerAction =
	| { kind: "abort"; nonce: string }
	| { kind: "fork"; exchangeId: number; nonce: string }
	| { kind: "clear"; nonce: string };

export interface PaneBridgeState {
	version: 1;
	activeIndex: number;
	exchanges: readonly BtwExchange[];
	updatedAt: number;
}

export interface PaneBridgeCallbacks {
	onAbort: () => void;
	onFork: (exchangeId: number) => void;
	onClear: () => void;
}

const ACTION_POLL_MS = 80;

export function getPaneViewerScriptPath(): string {
	const currentDir = dirname(fileURLToPath(import.meta.url));
	return join(currentDir, "btw-pane-viewer.mjs");
}

function isProcessAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) {
		return false;
	}
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

export class BtwPaneBridge {
	public readonly dirPath: string;
	public readonly stateFilePath: string;
	public readonly actionFilePath: string;
	public readonly pidFilePath: string;

	private pollTimer: ReturnType<typeof setInterval> | undefined;
	private lastActionNonce = "";
	private callbacks: PaneBridgeCallbacks;

	constructor(callbacks: PaneBridgeCallbacks) {
		this.callbacks = callbacks;
		this.dirPath = join(tmpdir(), `pi-btw-${process.pid}-${randomUUID().slice(0, 8)}`);
		mkdirSync(this.dirPath, { recursive: true });
		this.stateFilePath = join(this.dirPath, "state.json");
		this.actionFilePath = join(this.dirPath, "action.json");
		this.pidFilePath = join(this.dirPath, "viewer.pid");
	}

	public setCallbacks(callbacks: PaneBridgeCallbacks): void {
		this.callbacks = callbacks;
	}

	public syncState(exchanges: readonly BtwExchange[], activeIndex: number): void {
		const payload: PaneBridgeState = {
			version: 1,
			activeIndex,
			exchanges,
			updatedAt: Date.now(),
		};
		const tempPath = `${this.stateFilePath}.tmp`;
		writeFileSync(tempPath, JSON.stringify(payload), "utf8");
		renameSync(tempPath, this.stateFilePath);
	}

	public isViewerAlive(): boolean {
		if (!existsSync(this.pidFilePath)) {
			return false;
		}
		try {
			const pid = Number.parseInt(readFileSync(this.pidFilePath, "utf8").trim(), 10);
			return isProcessAlive(pid);
		} catch {
			return false;
		}
	}

	public startPollingActions(): void {
		if (this.pollTimer) {
			return;
		}
		this.pollTimer = setInterval(() => {
			this.checkActionFile();
		}, ACTION_POLL_MS);
	}

	public stopPollingActions(): void {
		if (this.pollTimer) {
			clearInterval(this.pollTimer);
			this.pollTimer = undefined;
		}
	}

	private checkActionFile(): void {
		if (!existsSync(this.actionFilePath)) {
			return;
		}
		try {
			const raw = readFileSync(this.actionFilePath, "utf8");
			const parsed: unknown = JSON.parse(raw);
			if (typeof parsed !== "object" || parsed === null) {
				return;
			}
			const action = parsed as Partial<PaneViewerAction>;
			if (typeof action.nonce !== "string" || action.nonce === this.lastActionNonce) {
				return;
			}
			this.lastActionNonce = action.nonce;

			if (action.kind === "abort") {
				this.callbacks.onAbort();
			} else if (action.kind === "fork" && typeof action.exchangeId === "number") {
				this.callbacks.onFork(action.exchangeId);
			} else if (action.kind === "clear") {
				this.callbacks.onClear();
			}
		} catch {
			// Ignore partially written files; next poll will read cleanly.
		}
	}

	public dispose(): void {
		this.stopPollingActions();
		try {
			rmSync(this.dirPath, { recursive: true, force: true });
		} catch {
			// Ignore cleanup failures on exit.
		}
	}
}
