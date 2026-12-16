# Changelog

## [0.1.0] - 2026-12-16

- Initial release with Claude Code `/btw` feature parity for Pi.
- Single-turn, zero-tool side questions that reuse active session context and system prompt without polluting history.
- Floating dismissible Markdown overlay with live streaming, abort on `Esc`, dismiss on `Space`/`Enter`/`Esc`, scrolling, clipboard copy (`c`), fork to editor (`f`), in-memory session history navigation (`←`/`→`), and clear (`x`).
- Automatic trimming of incomplete trailing tool-call turns when invoked while the main agent is mid-tool execution.
