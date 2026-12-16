# Changelog

## [0.2.0] - 2026-12-16

- Add configurable split-right pane display mode for `rex`, `cmux`, `herdr`, and `tmux`, with automatic fallback to the floating overlay.
- Add `/btw:config` command (interactive selector + inline `enable`/`disable`/`split on|off`/`floating`/`<mux> on|off`/`status`) persisted to `~/.pi/agent/pi-btw.json`, plus `PI_BTW_SPLIT_PANE` env override.
- Add per-invocation `--split` and `--floating` flags on `/btw`.
- Add standalone zero-dependency pane viewer (`extensions/btw-pane-viewer.mjs`) with live streaming, abort, scrolling, copy, fork to editor, history browsing, and clear.

## [0.1.0] - 2026-12-16

- Initial release with Claude Code `/btw` feature parity for Pi.
- Single-turn, zero-tool side questions that reuse active session context and system prompt without polluting history.
- Floating dismissible Markdown overlay with live streaming, abort on `Esc`, dismiss on `Space`/`Enter`/`Esc`, scrolling, clipboard copy (`c`), fork to editor (`f`), in-memory session history navigation (`←`/`→`), and clear (`x`).
- Automatic trimming of incomplete trailing tool-call turns when invoked while the main agent is mid-tool execution.
