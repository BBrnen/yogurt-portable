# Yogurt Reader (Ultra-Lightweight Native Reader)

A tiny (~2.2 MB single portable `.exe`, ~25–40 MB RAM, 0% idle CPU) native Windows reader for Yogurt meeting libraries — built specifically so low-spec laptops and older PCs can read, search, edit, organize, and play back already-summarized and transcribed Yogurt meetings smoothly.

## What's stripped out
- No Electron / bundled Chromium (~235 MB saved)
- No local AI / LLM runtime (`node-llama-cpp`, CUDA, Vulkan DLLs — ~610 MB saved)
- No Whisper / Parakeet / Silero VAD / audio recording binaries (~50 MB saved)
- No background call-detection watcher, tray daemon, iPhone companion, calendar polling, MCP pipe, or auto-updater
- Exits cleanly when closed (frees 100% of memory immediately)

## What's included
- **Full Yogurt compatibility**: Opens `%APPDATA%\Yogurt\yogurt.db` directly (or runs in Portable Mode if a `portable.txt` file or `yogurt-portable-data` folder sits next to `Yogurt-Reader.exe`).
- **Summaries, My Notes & Transcripts**: Clean Markdown rendering, double-click/Edit inline Markdown editing with autosave, grouped speaker turns with Yogurt's speaker colors & timestamps, and `Ctrl+F` in-transcript search.
- **Instant Full-Text Search (`Ctrl+K`)**: SQLite FTS5 search across titles, summaries, notes, transcripts, and attendees.
- **Folders & Trash**: Create/edit/color folders, assign meetings to folders, rename meetings, Trash & Restore.
- **Optional Audio Playback**: If a backup includes audio tracks (`me`/`them`), a lightweight HTTP Range streaming player appears automatically with transcript click-to-seek and a "Remove audio" option to reclaim disk space.
- **One-Click Backup Folder Sync**: Reads and writes standard `Yogurt backup.zip` files (both text-only and audio backups, with `updateExisting` sync).
- **Markdown Export**: Copy meeting as Markdown or save as `.md`.
- **Light / Dark / Match Windows** theme with native Windows dark title bar.

## Build from source (Windows)

```powershell
cargo build --release --manifest-path reader\Cargo.toml
```

Output: `reader\target\release\Yogurt-Reader.exe` (~2.2 MB standalone portable executable; uses Windows' built-in Edge WebView2 runtime).
