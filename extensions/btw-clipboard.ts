import { spawnSync } from "node:child_process";

interface ClipboardCommand {
	command: string;
	args: string[];
}

function getPlatformClipboardCommands(platform: NodeJS.Platform): ClipboardCommand[] {
	if (platform === "darwin") {
		return [{ command: "pbcopy", args: [] }];
	}
	if (platform === "win32") {
		return [{ command: "clip.exe", args: [] }];
	}
	return [
		{ command: "wl-copy", args: [] },
		{ command: "xclip", args: ["-selection", "clipboard"] },
		{ command: "xsel", args: ["--clipboard", "--input"] },
	];
}

export function writeOsc52Clipboard(text: string): boolean {
	if (!process.stdout.isTTY) {
		return false;
	}
	try {
		const encoded = Buffer.from(text, "utf8").toString("base64");
		process.stdout.write(`\x1b]52;c;${encoded}\x07`);
		return true;
	} catch {
		return false;
	}
}

export function copyToClipboard(text: string): boolean {
	let copied = false;

	for (const candidate of getPlatformClipboardCommands(process.platform)) {
		try {
			const result = spawnSync(candidate.command, candidate.args, {
				input: text,
				encoding: "utf8",
				timeout: 1500,
				stdio: ["pipe", "ignore", "ignore"],
			});
			if (!result.error && result.status === 0) {
				copied = true;
				break;
			}
		} catch {
			// Ignore missing clipboard binaries and try next fallback.
		}
	}

	if (writeOsc52Clipboard(text)) {
		copied = true;
	}

	return copied;
}
