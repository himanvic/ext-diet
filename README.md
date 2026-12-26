![ExtDiet — Extension Bloat & Usage Profiler](https://raw.githubusercontent.com/himanvic/ext-diet/main/assets/banner.png)

# ExtDiet — Extension Bloat & Usage Profiler

[![VS Code Marketplace](https://img.shields.io/badge/VS%20Code%20Marketplace-ExtDiet-007ACC.svg)](https://marketplace.visualstudio.com/items?itemName=himanvic.ext-diet)
[![Open VSX](https://img.shields.io/badge/Open%20VSX-ExtDiet-C160EF.svg)](https://open-vsx.org/extension/himanvic/ext-diet)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen.svg)](#architecture)
[![Offline First](https://img.shields.io/badge/network%20requests-0-brightgreen.svg)](#privacy--security)
[![VS Code Engine](https://img.shields.io/badge/vscode-%5E1.85.0-007ACC.svg)](#compatibility)

**ExtDiet** is a local-first extension profiler for Visual Studio Code and VS Code-compatible editors. It audits extension disk footprint, separates high-risk startup triggers from background loaders, tracks genuine long-term activation history across sessions, exports clean Markdown and JSON reports, and guides dependency-safe cleanup—without adding bloat to your editor.

---

## Interface Overview

ExtDiet uses a **compact two-panel native sidebar** built exclusively on VS Code's native `TreeView` API (zero Webviews, zero Chromium iframe overhead):

![ExtDiet Diet Overview & Extension Profiler](https://raw.githubusercontent.com/himanvic/ext-diet/main/assets/overview-preview.png)

---

## Key Features

### Immediate Day-1 Diagnostics
- **Compact Diet Overview:** Deterministic Health Grade (`A+`–`F`), Top-3 disk concentration, startup breakdown (`*` vs `onStartupFinished`), tracking progress, and cumulative space reclaimed—in 4 high-contrast rows.
- **Semantic Color Tiers:** Theme-native Codicon colors highlight high-risk `*` blockers and `> 100 MB` heavyweights (red), `20–100 MB` / dormant items (orange), background loaders (yellow), active/safe tools (green), and lightweight extensions (blue).
- **Local Clutter Hints:** Surfaces unused themes, overlapping formatters/linters, and shared `onLanguage` triggers directly from local manifests.

### Accurate, Zero-False-Positive Usage Tracking
- **No Day-1 False Alarms:** Newly observed extensions stay in *Idle / Tracking* until they exceed your configured `extDiet.dormantDays` window (default `30` days).
- **Workspace-Disabled Safe:** Confirms actual on-disk presence before counting a missing extension as uninstalled, preserving usage history and pinned flags when extensions are merely disabled in a specific workspace.
- **Smart Manifest Classification:** Keeps pure Extension Packs, keymaps, snippets, and color/icon themes (including JS-backed icon themes) separate from executable code extensions, while accurately tracking companion-bundled runtimes and catching theme-bearing `*` startup blockers.
- **Compact 2-Row Inline Inspector:** Expand any extension to view disk share, version, one-click OS folder reveal, dependency/pack safety status, and session history.

### Dependency-Safe Cleanup & Reports
- **Local Dependency & Pack Guard:** Cross-checks `extensionDependencies` and `extensionPack` manifests before uninstalling and distinguishes hard requirements (*Required by*) from pack memberships (*Part of pack*).
- **Filter Lenses & Quick Clean Wizard:** Slice large profiles (*All*, *Heavy > 20 MB*, *Safe to Remove*, *Unused Themes*, *Always-On Only*) and batch-uninstall, pin, or copy validated `--disable-extension` CLI commands with live MB reclaim previews.
- **Markdown & JSON Reports:** Open clean, diffable `.md` tables or structured `.json` summaries directly in a new editor tab—zero scripts, zero temporary files, and zero network calls.
- **Workspace Cleanup & Manual Recalculation:** Add inactive extensions to `.vscode/extensions.json` (`unwantedRecommendations`) with a comment-preserving JSONC updater, or run **Recalculate Disk Sizes** anytime from the profiler menu.

---

## Architecture

| Metric | Specification | Detail |
| :--- | :--- | :--- |
| **Runtime Dependencies** | `0` (`"dependencies": {}`) | VS Code API + Node.js built-ins only |
| **Package Size (`.vsix`)** | `< 40 KB` | Single minified CJS bundle targeting Node 18+ |
| **UI Architecture** | `100%` Native | Zero Webviews (`~1–2 MB` RAM footprint) |
| **Startup Blocking** | `0 ms` | `onStartupFinished` + 15-second deferred initial scan |
| **Disk I/O & SSD Wear** | Minimal | Bounded parallel scan cached by `id@version`; throttled updates & debounced atomic writes |
| **Network & Telemetry** | `0` requests | 100% offline execution |

---

## Privacy & Security

- **100% Offline:** Zero outbound HTTP requests and zero analytics.
- **Salted Workspace Digests:** Workspace folder URIs are stored locally only as truncated 8-character salted `SHA-256` digests (random per-install local salt in `globalState`); raw folder paths never appear in `usage-db.json` or exported reports.
- **Crash-Safe, Multi-Window Storage:** Atomic temp-file replacement with Windows lock retry (`EPERM` / `EACCES` / `EBUSY`), cross-window read-merge-write, and automatic quarantine/recovery on corrupt JSON.
- **Hardened Outputs & CLI:** Markdown and tooltip strings escape untrusted extension metadata, and copied `--disable-extension` commands strictly validate extension IDs against shell metacharacters.
- **Security Policy:** See [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

---

## Configuration

| Setting | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `extDiet.dormantDays` | `number` | `30` | Days without activation before a tracked code extension is promoted to *Confirmed Dormant*. |
| `extDiet.sortBy` | `"lastUsed", "diskSize"` | `"lastUsed"` | Default sort order inside profiler buckets (*Heavyweight* always sorts by disk size). |
| `extDiet.showStatusBar` | `boolean` | `true` | Show a compact status bar indicator when confirmed dormant count meets threshold. |
| `extDiet.statusBarThreshold` | `number` | `1` | Minimum confirmed dormant extensions required before showing the status bar badge. |
| `extDiet.showActivityBadge` | `boolean` | `true` | Show a count badge on the ExtDiet Activity Bar icon when confirmed dormant or `*` startup risks exist. |

---

## Compatibility

One universal `.vsix` runs across **Windows, macOS, and Linux (x64 & ARM64)** on any editor implementing VS Code API `^1.85.0`:

- **Visual Studio Code** (Visual Studio Marketplace)
- **VSCodium, Cursor, Windsurf, Eclipse Theia** (Open VSX Registry)

Copied disable CLI commands automatically adapt to your active editor (`code`, `code-insiders`, `codium`, `cursor`, or `windsurf`).

---

## License

MIT © [himanvic](https://github.com/himanvic)
