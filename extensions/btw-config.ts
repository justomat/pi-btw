import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const SUPPORTED_MULTIPLEXERS = ["rex", "cmux", "herdr", "tmux"] as const;
export type SupportedMultiplexer = (typeof SUPPORTED_MULTIPLEXERS)[number];

export interface BtwConfig {
	/** Open /btw in a split-right pane when inside an enabled multiplexer. */
	splitPane: boolean;
	/** Per-multiplexer enable/disable switches. */
	multiplexers: Record<SupportedMultiplexer, boolean>;
}

export const DEFAULT_BTW_CONFIG: BtwConfig = {
	splitPane: false,
	multiplexers: {
		rex: true,
		cmux: true,
		herdr: true,
		tmux: true,
	},
};

export function getBtwConfigPath(env: NodeJS.ProcessEnv = process.env): string {
	if (env.PI_BTW_CONFIG_PATH && env.PI_BTW_CONFIG_PATH.trim().length > 0) {
		return env.PI_BTW_CONFIG_PATH.trim();
	}
	return join(homedir(), ".pi", "agent", "pi-btw.json");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeBtwConfig(raw: unknown): BtwConfig {
	const base: BtwConfig = {
		splitPane: DEFAULT_BTW_CONFIG.splitPane,
		multiplexers: { ...DEFAULT_BTW_CONFIG.multiplexers },
	};

	if (!isRecord(raw)) {
		return base;
	}

	if (typeof raw.splitPane === "boolean") {
		base.splitPane = raw.splitPane;
	}

	if (isRecord(raw.multiplexers)) {
		for (const mux of SUPPORTED_MULTIPLEXERS) {
			const entry = raw.multiplexers[mux];
			if (typeof entry === "boolean") {
				base.multiplexers[mux] = entry;
			}
		}
	}

	return base;
}

export function loadBtwConfig(configPath = getBtwConfigPath(), env: NodeJS.ProcessEnv = process.env): BtwConfig {
	let parsed: unknown = undefined;
	try {
		const raw = readFileSync(configPath, "utf8");
		parsed = JSON.parse(raw);
	} catch {
		parsed = undefined;
	}

	const config = normalizeBtwConfig(parsed);

	// Optional environment override for per-shell testing or automation.
	const envToggle = env.PI_BTW_SPLIT_PANE?.trim().toLowerCase();
	if (envToggle === "1" || envToggle === "true" || envToggle === "on") {
		config.splitPane = true;
	} else if (envToggle === "0" || envToggle === "false" || envToggle === "off") {
		config.splitPane = false;
	}

	return config;
}

export function saveBtwConfig(config: BtwConfig, configPath = getBtwConfigPath()): void {
	mkdirSync(dirname(configPath), { recursive: true });
	writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

export function isSupportedMultiplexer(value: string): value is SupportedMultiplexer {
	return (SUPPORTED_MULTIPLEXERS as readonly string[]).includes(value);
}
