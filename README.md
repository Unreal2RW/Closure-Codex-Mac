# Closure for Mac

**English** · [简体中文](README.zh-CN.md)

An unofficial macOS port of [Closure-Codex](https://github.com/OndoP3901/Closure-Codex). Drag Closure between displays, play voice lines, and get optional notifications when Codex finishes a task or needs your input. The companion also works without Codex.

## Language

On first launch, Closure uses the first language in your macOS preferred languages. Both Simplified and Traditional Chinese select the Simplified Chinese interface. All other languages select English. Closure saves the choice locally.

- **Interface and subtitles** — Open the menu bar robot → Settings → General → Interface language. To switch from Chinese, choose **设置 → 通用 → 界面语言 → English**. The companion and settings window reload automatically.
- **Voices** — Go to Settings → Audio → Voice language. Mandarin, Japanese, English and Korean are independent of the interface. The 19 additional terminal clips only have Mandarin and Japanese recordings. English and Korean voice selections fall back to Mandarin for those clips.
- **Dialogue** — Operator subtitles use [Arknights Terra Wiki’s English dialogue](https://arknights.wiki.gg/wiki/Closure/Dialogue), matched to [PRTS voice IDs](https://prts.wiki/w/可露希尔/语音记录). The additional terminal subtitles are unofficial translations.

## Using Closure

Open **Closure for Mac.app**. To bring Closure to another display, move the pointer there and choose **Show Closure** from the robot menu. Click the character to interact or drag to reposition. Clicks outside the character pass through to other windows.

Right-click Closure for quick controls, or choose **All Settings…** for the full window. Settings save automatically. Put the app in a permanent location before enabling **Launch at login**. Disable that option before moving the app.

Low Power Mode is off by default. When enabled, the default interaction limit is 60 FPS, work animations run at up to 30 FPS, and idle animation drops from 15 FPS to 8 FPS after one minute. Both modes pause animation and chat polling while hidden or locked.

## Codex integration and privacy

Enable Codex integration under **General**. It is off by default. Closure reads local rollout logs in `$CODEX_HOME/sessions` (normally `~/.codex/sessions`). Logs may contain message text. The interface receives status, counters and usage data. Disabling integration stops polling.

- Task completion triggers animation and voice feedback. Successful tools may trigger a silent celebration. Failed tools have separate feedback.
- Structured questions and approval requests keep a bubble visible and play one reminder. Closure cannot answer or approve for you. A command requesting extra permissions can trigger a speculative reminder after five seconds.
- **Usage and limits** shows recorded token counts and quota snapshots. Updates may be delayed.
- Closure follows recent activity, so selecting an existing chat alone may not switch the companion. For Project chats, it also reads local activity metadata from `sqlite/codex.db` under the Codex home directory. It does not read database titles or messages. A recent update can trigger completion feedback even if the task failed or stopped. JSONL monitoring continues if SQLite is unavailable.

## Closure dark theme

Choose **Copy & Open Settings** in General, or copy [the theme text](themes/Closure-Dark-Mac.txt). In Codex Appearance, choose the dark theme, select **Import theme**, paste and confirm. Copying replaces the clipboard contents.

**Apply Theme** and **Restore Theme** take effect after fully quitting and reopening Codex. They update only `appearanceTheme`, `appearanceDarkChromeTheme` and `appearanceDarkCodeThemeId` under `desktop` in `$CODEX_HOME/config.toml`. Closure keeps the previous fields in `closure-mac-theme-backup.toml` until restoration. If you edit the theme separately, Closure preserves your changes and backup. Never replace the entire configuration with this partial backup.

## Build from source

Install Xcode Command Line Tools and stable Rust. From the repository root, run

```sh
cd tauri
cargo run --release
```

For diagnostic logging, quit any running instance and use `cargo logs` in the same directory. Project activity is labeled `[Project]`.

To build a standalone app from this repository, run the following in `tauri/`.

```sh
cargo install tauri-cli --version '^2' --locked
cargo tauri build --bundles app
```

The bundle is written to `target/release/bundle/macos/Closure for Mac.app`. The maintainer’s optional external `Build.command` script requires an existing app template next to the repository. It applies a custom Finder icon and replaces that template after signing. This port uses private macOS transparency APIs and is intended for personal use.

## Source and credits

[Native code](tauri/src/) · [Webviews](tauri/frontend/) · [Shared companion assets](shared/companion/) · [Icons](tauri/icons/) · [Third-party notices](THIRD-PARTY-NOTICES.md)
