# Xiaox Codex Skin Studio

A local skin switcher for **Codex Desktop** and **WorkBuddy (Tencent CodeBuddy Desktop)**. Themes are injected at runtime over loopback Chrome DevTools Protocol; `app.asar`, application binaries and signature resources are never modified, and the native UI can be restored at any time.

This repository is a personal fork of [HeiGe Codex Skin Studio](https://github.com/HeiGeAi/heige-codex-skin-studio) `5.5.18`, currently at **0.5.6**. Fork changes are logged in [FORK-README.md](FORK-README.md). Upstream code is MIT; this fork keeps MIT for code only — artwork is not covered, see [Attribution and licensing](#attribution-and-licensing).

## How it works

Both clients are Electron apps with their UI bundled into `app.asar`. Repacking breaks the signature, has to be redone on every client update, and can trip integrity checks.

This project takes the other road: launch the client with debugging enabled on a loopback address, then inject a theme stylesheet into the renderer over CDP. The client itself is untouched, and removing the injection returns the native UI.

The tradeoff is re-injection on every launch, so a keeper (a Windows scheduled task or a detached process) holds the session and re-discovers the same window after a reload, a DOM remount, or a dropped CDP connection.

## Features

- **Two targets**: pick Codex or WorkBuddy at the top of the window. Theme libraries, session state and operation logs stay isolated per product
- **<!-- heige-bundled-theme-count -->13 built-in presets**: listed below, with previews verified against source-image and PNG digests
- **Your own themes**: drop in a PNG／JPEG／WebP and get a palette plus backdrop
- **Theme center**: reachable from the client's top menu; controls opacity, readability and backdrop layout
- **Online library**: the DreamSkin catalog with search, sort, paging, preview and install. It only loads when you click, never on startup
- **Update management**: version takeover, ignore, pin, install an older build or downgrade — each behind an explicit confirmation
- **Reversible**: pause, resume, or restore the native UI

## Built-in themes

| Family | Themes |
| --- | --- |
| High detail | `miku-488137` |
| Genshin Impact | `genshin-dawn` · `genshin-night` |
| Wuthering Waves | `wuthering-echo` · `wuthering-tide` |
| Naruto | `naruto-hokage` · `naruto-sasuke` |
| Love and Deepspace | `deepspace-dawn` · `deepspace-star` |
| Dragon Ball | `dragonball-nimbus` · `dragonball-super-saiyan` |
| Easter egg | `dalao-dianyan` |
| Light readable | `caishen-readable` |

Sources and redistribution status are recorded per file in [ASSET_PROVENANCE.md](ASSET_PROVENANCE.md); verify with `node scripts/check-asset-provenance.mjs --check`.

## Persistence semantics

- The top-menu persist switch is the only supported way to enable persistence
- Turning it off keeps the current session skinned and restores the native UI on the next launch
- To re-enable: open the launcher to restore the current session, then switch persistence back on in the top menu
- Saying "enable HeiGe skin" to Codex goes through the same supported path
- `scripts/windows/enable-skin.bat` affects the current session only and never creates a persist task
- `scripts/enable-persist.command` is deprecated and exits non-zero when called directly

## Your own uploads

- New menu uploads become durable user themes in the per-product user theme library
- The legacy `custom-upload` entry stays a local compatibility slot and no longer accepts new content
- New uploads no longer write to the shortcut slot; the user theme library is authoritative

## Getting started

### Windows

No prebuilt EXE is committed. Build it:

```powershell
npm ci
npm run build:exe
```

The output under `output/` targets Windows 10／11 x64 and bundles a Node runtime. Local builds are unsigned; check the adjacent SHA-256 and build record. The supported entry points are `scripts/windows/apply.ps1`, `scripts/windows/enable-skin.bat` and `scripts/windows/restore.ps1` — bypassing them and running the Node CLI directly is refused by design.

### macOS

```bash
git clone <this repository>
cd heige-codex-skin-studio
./scripts/install.command
```

The installer creates a standalone skin launcher that toggles Codex and WorkBuddy skins independently and offers one-click repair plus diagnostics.

### CLI

Requires **Node.js 22 or newer**.

```bash
node src/cli.mjs doctor
node src/cli.mjs status
node src/cli.mjs list
node src/cli.mjs apply
```

## Development

There are no third-party runtime dependencies; every dependency is a development dependency used for tests and deterministic packaging.

```bash
npm test
npm run test:fork
node scripts/check-asset-provenance.mjs --check
```

## Known limits

- The client must allow a loopback debugging connection. Port 9341 serves Codex, 9342 serves WorkBuddy. Loopback CDP is unauthenticated, so local same-user processes remain inside the threat boundary — see [SECURITY.md](SECURITY.md)
- Windows Store／MSIX clients with loopback isolation need `scripts/windows/enable-loopback.bat` once; live validation for that channel is still pending
- WorkBuddy minimizes to the tray on window close; quit it fully before applying a skin
- Major client upgrades may require adaptation of launch flags, target detection or selectors
- The online library depends on a third-party catalog service

## Attribution and licensing

**Upstream**: [HeiGe Codex Skin Studio](https://github.com/HeiGeAi/heige-codex-skin-studio) `5.5.18` by HeiGeAi (Blake Xu). This fork modifies that code and keeps some of its naming and design.

**Code license**: [MIT](LICENSE), Copyright (c) 2026 HeiGeAi (Blake Xu). Fork additions are MIT as well.

**Artwork is outside MIT**. Character art, theme images, icons and screenshots remain with their respective rights holders, and most have no verifiable license chain. Per-file status lives in [ASSET_PROVENANCE.md](ASSET_PROVENANCE.md) and [NOTICE.md](NOTICE.md). Obtain permission or substitute original artwork before redistributing or using commercially.

**Unofficial**: not affiliated with, endorsed by, or sponsored by OpenAI, Crypton Future Media, miHoYo／HoYoverse, Kuro Games, Shueisha or Papergames. No commercial license is granted.
