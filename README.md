# Advanced Code for SiYuan

Advanced Code brings a modern, multi-tab **CodeMirror 6** code block experience to SiYuan, with reliable bidirectional conversion between native SiYuan fenced code blocks and Advanced Code blocks.

## Features

- **CodeMirror 6 Editor**: Line numbers, code folding, undo/redo history, tab indentation, line wrapping, and syntax highlighting for common programming languages. Code stays left-aligned even when the surrounding text is justified.
- **One-Click Copy Code**: Copy the active tab's code directly from the header bar (available even when the block is collapsed) with instant visual confirmation and clipboard fallback.
- **Multi-Tab Management**: Add, delete, switch, rename, and drag-and-drop reorder tabs within a single code block.
- **Independent Block & Tab Titles**: Set an overall title for the code block separately from each tab's label.
- **Collapsible View**: Collapse a code block down to a clean single-line header bar while preserving tab state and one-click copy access.
- **Refined Light & Dark UI**: Harmonized with SiYuan themes, featuring clean `1px` borders, subtle focus rings, borderless-at-rest inline title inputs, crisp SVG toolbar icons, tuned light/dark syntax palettes, and mobile-friendly responsive layout.
- **Reliable Sync & Zero Flicker**:
  - Per-element mounting that preserves Protyle's native block structure and supports split panes / block previews without re-render loops.
  - In-place tab switching, language reconfiguration (`Compartment`), and external sync updates without tearing down the editor.
  - Serialized persistence queue with automatic flush on blur, tab switch, page hide, unmount, and conversion so edits are never dropped.
  - Decode-error protection banner that pauses auto-save if stored data cannot be parsed.
- **Safe Bidirectional Conversion**:
  - Convert selected native code blocks to Advanced Code while preserving code, language, and existing block attributes (`bookmark`, `name`, `alias`, `memo`, custom attributes).
  - Convert Advanced Code blocks back to native fenced code blocks with dynamic backtick fence sizing (safely handles nested ```` ``` ```` blocks, empty code blocks, and CRLF line endings). Multiple tabs are restored as adjacent native code blocks.
  - Document-wide batch conversion commands (including blocks currently scrolled off-screen).
- **Automatic Cleanup on Uninstall**: Uninstalling the plugin converts all Advanced Code blocks back into standard native SiYuan code blocks.

## Usage

- **Insert a new block**: Type `/advanced code`, `/acode`, `/高级代码块`, or `/多标签代码块` in the editor.
- **Convert a single block**: Click the block icon menu → **转换为 Advanced Code** / **转回原生代码块**, or click the convert icon in the Advanced Code header.
- **Batch convert current document**: Use the block icon menu or command palette (**Batch convert current document native code blocks to Advanced Code** / **Batch convert current document Advanced Code blocks to native code**).
- **Copy code**: Click the copy icon in the top-right action bar.
- **Reorder tabs**: Drag and drop tab pills horizontally.

## Known Limits

- SiYuan currently marks `/api/transactions` as internal. This plugin uses the official kernel block update/insert and block-attribute APIs (`/api/block/updateBlock`, `/api/block/insertBlock`, `/api/attr/setBlockAttrs`). Batch conversion runs block by block, and undo granularity depends on the current SiYuan kernel history implementation.
- Inline code cloze (`==mark==`) is intentionally not implemented because `==...==` inside fenced code blocks is literal source code rather than SiYuan cloze markup.
