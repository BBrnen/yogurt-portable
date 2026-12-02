# Yogurt Reader (Ultra-Lightweight Native Reader & Editor)

A tiny (~2.4 MB single portable `.exe`, 0% idle CPU, ~19–69 MB physical Working Set / ~101 MB private commit across the full WebView2 process tree) native Windows reader and editor for Yogurt meeting libraries — tuned specifically so slow, low-RAM laptops can read, search, edit, organize, and play back Yogurt meetings smoothly without Electron, local LLMs, or recording daemons.

## What's stripped out & tuned for slow laptops
- No Electron / bundled Chromium (~235 MB saved)
- No local AI / LLM runtime (`node-llama-cpp`, CUDA, Vulkan DLLs — ~610 MB saved)
- No Whisper / Parakeet / Silero VAD / audio recording binaries (~50 MB saved)
- No background call-detection watcher, tray daemon, iPhone companion, calendar polling, MCP pipe, or auto-updater
- **Low-footprint WebView2 profile**: disables GPU/Dawn/WebGPU/SkiaGraphite subprocess overhead (`--disable-gpu --disable-gpu-compositing`, opt-in GPU with `YOGURT_GPU=1`), enables Chromium low-end-device mode & V8 `--optimize-for-size`, sets `MemoryUsageLevel::Low`, suspends the renderer (`TrySuspend`) + trims working sets when minimized (while staying awake if audio is playing), and prevents accidental duplicate windows via a per-library single-instance guard (`YOGURT_ALLOW_MULTI=1` to bypass).
- **Fast local backend & UI**: bounded 3-thread I/O pool, dual read/write SQLite WAL connections with bounded cache and fast-path startup, compile-time minified UI assets served synchronously, `content-visibility: auto` + delegated DOM events + incremental `Ctrl+F` transcript search, rAF + `translate3d` panel dragging with zero backdrop blur, and streaming backup I/O.
- Exits cleanly when closed (frees 100% of memory immediately)

## What's included
- **Full Yogurt compatibility**: Opens `%APPDATA%\Yogurt\yogurt.db` directly (or runs in Portable Mode if a `portable.txt` file or `yogurt-portable-data` folder sits next to `Yogurt-Reader.exe`).
- **Original Yogurt Inline Editing Everywhere**:
  - **Summary & My Notes**: Always-editable rich WYSIWYG Markdown editor (no "Edit" button!) with live Markdown shortcuts (`# `, `- `, `1. `), nested lists, `<mine>` highlighting, floating selection formatting toolbar (Bold, Italic, Heading, Lists), and silent autosave.
  - **Transcript**: Grouped speech bubbles with Yogurt's speaker color palette; click any line's text to edit inline right at the cursor, clear a line to remove it, click any speaker name to rename speakers, full Undo/Redo history (`Ctrl+Z`/`Ctrl+Shift+Z`), and `Ctrl+F` in-transcript search.
  - **Attendees / People**: Click the attendees chip below the title to add (with autocomplete), edit names & emails, or remove attendees with Undo.
  - **Title, Folders & Multi-Select**: Click-to-rename meeting and folder titles, 24 folder icons & 8 folder colors, drag-to-reorder folders, drag meetings into folders, multi-select batch actions, New note (`Ctrl+N`), Trash & Restore with Undo.
- **Unified 1 / 2 / 3-Panel Draggable, Floating & Snap-Dockable Layout**: Drag any tab (`Transcript`, `My notes`, `Summary`) directly or pop out a panel to float or snap-dock 1, 2, or 3 panels side-by-side with resizable dividers.
- **Continuous Persistent Audio Playback**: Floating pill audio player stays mounted and plays continuously when switching between `Transcript`, `My notes`, and `Summary` — never stopping or resetting to the beginning unless you pause/stop or leave the meeting.
- **Instant Full-Text Search (`Ctrl+K`)**: SQLite FTS5 search across titles, summaries, notes, transcripts, and attendees.
- **One-Click Backup Folder Sync & Share**: Reads/writes standard `Yogurt backup.zip` files plus Share menu (`Copy summary`, `Copy my notes`, `Copy transcript`, `Save Markdown…`).
- **Color Palette Themes**: Match Windows, Light, Dark, **Pink**, and **Pink Dark** palettes with visual previews and matching native Windows title bar.

## Build from source (Windows)

```powershell
cargo build --release --manifest-path reader\Cargo.toml
```

Output: `reader\target\release\Yogurt-Reader.exe` (~2.4 MB standalone portable executable; uses Windows' built-in Edge WebView2 runtime).
