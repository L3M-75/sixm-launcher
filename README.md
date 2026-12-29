# SixM Launcher

The official launcher for **SixM**, an original red/black multiplayer platform
for GTA V community servers. Built from scratch (Electron shell, plain
HTML/CSS/JS renderer, zero-dependency core logic) — no third-party launcher
code, assets, or branding are included.

**Download:** https://l3m-75.github.io/sixm/download.html
**Website:** https://l3m-75.github.io/sixm/

A legitimate, up-to-date copy of the game is required. The launcher only
verifies that the game executable exists in the folder you select and launches
it. It contains no injection, no DRM bypass, and no modification of game
files. SixM is not affiliated with or endorsed by Rockstar Games or
Take-Two Interactive.

## What it does

- **First-run setup**: asks you to select your game files folder. Any game
  folder is accepted: the launcher lists the `.exe` files it finds and lets
  you choose the main executable (`GTA5.exe` is auto-picked when present).
  Selecting a game other than GTA V shows a note that SixM multiplayer
  servers require GTA V, but never blocks opening, browsing, or settings;
  Play launches the executable you chose.
- **SBT auto-discovery**: SBT is the main launcher/game and SixM is the
  platform that runs it. If SBT is installed, SixM reads the game path from
  SBT's existing config (or a shared config / launch arguments), skips
  first-run setup, shows the game as SBT, and Play launches via SBT.
  Contract: [docs/SBT-INTEGRATION.md](docs/SBT-INTEGRATION.md).
- **Play**: big PLAY button, selected-server summary, game-folder status,
  quick direct-connect; launches the validated game executable.
- **Servers**: server browser with search, mode filters (All / Favorites /
  Allowlist / Roleplay / Racing / Drift / Freeroam), allowlist lock badge and
  queue length from the live master list, sort by players/ping/name,
  hide-full / hide-empty, player counts, ping, tags, favorite stars, and
  direct-connect by `host:port`.
- **Connecting screen**: deferral screen for allowlist servers — "Checking
  allowlist…", live queue position with Cancel, and rejection reason with a
  Discord invite button.
- **Downloads & updates**: auto-check on launch, incremental downloads (only
  changed files, SHA-256 verified, atomic apply with rollback), Stable/Canary
  channels, release notes and update history, and a server-resource content
  cache. See [docs/UPDATES.md](docs/UPDATES.md).
- **Settings**: game folder, graphics, audio/voice, language (EN/AR) — all
  persisted automatically.
- **Profile**: local display name/avatar, favorite-server count, and optional
  Discord user-ID linking so allowlist servers can verify your role.

## Build from source

Requires Node.js 20+.

```sh
npm ci            # install dev dependencies (Electron, electron-builder)
npm test          # unit tests (zero-dependency core, Node test runner)
npm start         # run the desktop app
npm run dev       # browser dev preview at http://localhost:3616
npm run dist:win  # Windows zip + NSIS installer into dist/ (run on Windows)
```

Windows release builds are produced by GitHub Actions
(`.github/workflows/build-windows-launcher.yml`, windows-latest) from this
repository's source.

## Code signing policy

Free code signing provided by [SignPath.io](https://signpath.io), certificate
by [SignPath Foundation](https://signpath.org).

Only release builds of the SixM Launcher for Windows built from this
repository by the GitHub Actions workflow above are submitted for signing; no
third-party binaries are signed through this project, other than the
unmodified open-source runtime components (Electron/Chromium and Node.js,
under their own licenses) bundled in the package.

- **Author / maintainer:** L3M-75 — writes and maintains the source code.
- **Reviewer:** L3M-75 — reviews changes before they reach a release.
- **Approver:** L3M-75 — approves each signing request for a release build.

All team members use multi-factor authentication (MFA) for both GitHub and
SignPath accounts. Full policy: [docs/CODE-SIGNING-POLICY.md](docs/CODE-SIGNING-POLICY.md)
and https://l3m-75.github.io/sixm/code-signing.html

## Privacy

The SixM Launcher does not collect or transmit personal data. Configuration
(selected game folder, settings, favorites, display name, and an optional
Discord user ID you enter) is stored locally on your PC. When browsing or
joining community servers it connects to the server list and to the server you
choose, which necessarily see your IP address and display name, as with any
multiplayer game client.

## License

Copyright © 2026 L3M-75.

This program is free software: you can redistribute it and/or modify it under
the terms of the **GNU General Public License, version 3** as published by the
Free Software Foundation. See the [LICENSE](LICENSE) file for the full text.
The SixM name and branding are not covered by the code license.

Bundled runtime components (Electron/Chromium, Node.js) remain under their
own open-source licenses.


## Host your own server (v0.1.2+)

Open the **Host Server** tab in the launcher: name your server, set max
players/port, optionally enable allowlist, and press **Start server**.
Friends join with the LAN address shown (same Wi-Fi) or your public
IP:port after forwarding the TCP port on your router. Live players,
chat and a server console are built in. A 24/7 public master list +
official main server needs VPS hosting (deploy pack in the platform repo).
