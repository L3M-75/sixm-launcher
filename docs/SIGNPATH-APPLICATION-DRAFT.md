# SignPath Foundation application — DRAFT (do not submit yet)

Prepared 2026-12-29. Owner approved 2026-12-29: launcher source published
under GPL-3.0 (platform/server code stays private). Remaining owner steps:
create SignPath account, enable MFA there and confirm GitHub MFA, then submit.

## Project name

SixM Launcher

## Project description (paste-ready)

SixM is an original, open-source multiplayer platform launcher for community
game servers, built from scratch (Electron shell, plain HTML/CSS/JS renderer,
zero-dependency core logic). It provides a server browser with search, filters,
favorites and direct connect; allowlist/queue-aware connecting screens;
settings and profile; and a self-update system with Stable/Canary channels,
incremental SHA-256-verified downloads and rollback.

A legitimate, up-to-date copy of the game is required. The launcher only
verifies that the game executable exists in the folder the user selects and
launches it. It contains no injection, no DRM bypass, no modification of game
files, and no cheat or security-circumvention functionality. SixM is not
affiliated with or endorsed by Rockstar Games or Take-Two Interactive.

Windows release builds are produced exclusively by GitHub Actions
(windows-latest, workflow .github/workflows/build-windows-launcher.yml) from
the public source repository; only our own binaries are submitted for signing.
The launcher lets the user select any game folder and main executable
(GTA5.exe auto-picked when present); SixM multiplayer servers require GTA V. The package bundles the unmodified Electron/Chromium
and Node.js runtimes under their own open-source licenses.

## Repository

https://github.com/L3M-75/sixm-launcher

## Download page

https://l3m-75.github.io/sixm/download.html

## Current release

https://github.com/L3M-75/sixm/releases/tag/v0.1.0
(SixM-Launcher-win-x64.zip — currently unsigned; SmartScreen/AV warnings are
the reason for this application)

## License

GPL-3.0 (SPDX: GPL-3.0-only) — full text in the repository LICENSE file.
The SixM name/branding are not covered by the code license.

## Code signing policy

https://l3m-75.github.io/sixm/code-signing.html
(also in the repository: docs/CODE-SIGNING-POLICY.md and README)

## Team

- Author / maintainer / reviewer / approver: L3M-75 (GitHub), MFA enabled on
  GitHub and SignPath.

## Where to submit (owner)

1. Create an account at https://signpath.io and enable MFA.
2. Confirm MFA is enabled on the GitHub account L3M-75.
3. Apply for the free open-source program:
   https://about.signpath.io/product/open-source
   (application form linked from that page; conditions:
   https://signpath.org/terms.html)
4. Paste the fields above. After approval, configure in SignPath + GitHub:
   secret SIGNPATH_API_TOKEN; vars SIGNPATH_ORGANIZATION_ID,
   SIGNPATH_PROJECT_SLUG, SIGNPATH_SIGNING_POLICY_SLUG,
   SIGNPATH_ARTIFACT_CONFIGURATION_SLUG — the workflow signing step then
   activates automatically.
