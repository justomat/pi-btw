# @justomat/pi-btw

Claude Code `/btw` feature parity for [Pi](https://pi.dev) (`@earendil-works/pi-coding-agent`).

Ask quick side questions during an active session without polluting your main conversation history or interrupting an ongoing agent run.

## Features

- **Single-turn side questions:** Run `/btw <question>` for a fast, one-off answer.
- **Runs while Pi is busy:** Executes immediately, even while the main agent is streaming or running tools, without pausing or cancelling the main turn.
- **Full context, zero tools:** Reads the active branch history (with compaction applied) and reuses the exact session system prompt so prompt caches stay warm. Sends no tools, so it never reads new files, edits code, or runs commands.
- **Safe mid-tool execution:** Automatically trims any incomplete trailing tool-call turn before sending the side question so providers never reject orphan `tool_use` blocks.
- **Zero history pollution:** Neither the question nor the answer enters the main conversation history or session JSONL file.
- **Dismissible floating overlay:** Streams Markdown live into a centered modal overlay.
  - `Space`, `Enter`, or `Esc` dismisses the overlay (`Esc` aborts if still streaming).
  - `↑` / `↓` (or `j` / `k`, `PageUp` / `PageDown`, `g` / `G`) scrolls long answers.
  - `c` copies the raw Markdown answer to the clipboard.
  - `f` forks the side Q&A into the main editor so you can send it with full tool access.
  - `←` / `→` (or `[` / `]`) browses previous `/btw` answers from the current session.
  - `x` clears in-memory `/btw` history.
- **Reopen last answer:** Run `/btw` with no arguments to reopen the latest side exchange.

## Install

From npm:

```bash
pi install npm:@justomat/pi-btw
```

Or from GitHub:

```bash
pi install git:github.com/justomat/pi-btw
```

Then reload Pi with `/reload` or restart your session.

## Usage

```text
/btw what port did we configure the dev server to use?
/btw
```

## Development

```bash
npm install
npm run check
```

## License

MIT
