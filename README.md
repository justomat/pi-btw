# @geraldi/pi-btw

Claude Code `/btw` feature parity for [Pi](https://pi.dev) (`@earendil-works/pi-coding-agent`), with optional split-right pane mode for `rex`, `cmux`, `herdr`, and `tmux`.

Ask quick side questions during an active session without polluting your main conversation history or interrupting an ongoing agent run.

## Features

- **Single-turn side questions:** Run `/btw <question>` for a fast, one-off answer.
- **Runs while Pi is busy:** Executes immediately, even while the main agent is streaming or running tools, without pausing or cancelling the main turn.
- **Full context, zero tools:** Reads the active branch history (with compaction applied) and reuses the exact session system prompt so prompt caches stay warm. Sends no tools, so it never reads new files, edits code, or runs commands.
- **Safe mid-tool execution:** Automatically trims any incomplete trailing tool-call turn before sending the side question so providers never reject orphan `tool_use` blocks.
- **Zero history pollution:** Neither the question nor the answer enters the main conversation history or session JSONL file.
- **Floating overlay or split-right pane:**
  - Defaults to a centered, dismissible floating overlay.
  - Optionally opens in a split-right pane when running inside `rex`, `cmux`, `herdr`, or `tmux` (with automatic fallback to the floating overlay if no enabled multiplexer is detected).
  - Supports identical keybindings in both views:
    - `Space`, `Enter`, or `Esc` dismisses/closes (`Esc` aborts if still streaming).
    - `↑` / `↓` (or `j` / `k`, `PageUp` / `PageDown`, `g` / `G`) scrolls long answers.
    - `c` copies the raw Markdown answer to the clipboard.
    - `f` forks the side Q&A into the main editor so you can send it with full tool access.
    - `←` / `→` (or `[` / `]`) browses previous `/btw` answers from the current session.
    - `x` clears in-memory `/btw` history.
- **Reopen last answer:** Run `/btw` with no arguments to reopen the latest side exchange.

## Install

From npm:

```bash
pi install npm:@geraldi/pi-btw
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
/btw --split what port did we configure the dev server to use?
/btw --floating what port did we configure the dev server to use?
```

## Split-Right Pane Configuration

Configure floating vs split-right pane mode with `/btw:config` (persisted in `~/.pi/agent/pi-btw.json`):

```text
/btw:config                  # Interactive toggle menu
/btw:config status           # Show current mode and detected multiplexer
/btw:config enable           # Enable split-right pane mode
/btw:config disable          # Disable split-right pane (use floating overlay)
/btw:config split on         # Same as enable
/btw:config split off        # Same as disable
/btw:config floating         # Same as disable
/btw:config rex off          # Disable a specific multiplexer (rex, cmux, herdr, tmux)
/btw:config tmux on          # Enable a specific multiplexer
```

You can also override split-pane mode per shell with `PI_BTW_SPLIT_PANE=1` or `PI_BTW_SPLIT_PANE=0`.

## Development

```bash
npm install
npm run check
```

## License

MIT
