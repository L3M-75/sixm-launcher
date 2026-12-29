# Code Signing Policy

Free code signing provided by [SignPath.io](https://signpath.io), certificate by
[SignPath Foundation](https://signpath.org).

## What is signed

Only release builds of the SixM Launcher for Windows (`SixM.exe`, distributed in
`SixM-Launcher-win-x64.zip`) built from this repository's source code by the
GitHub Actions workflow in `.github/workflows/build-windows-launcher.yml` are
submitted for signing. No third-party binaries are signed through this project,
other than the unmodified open-source runtime components (Electron/Chromium and
Node.js, under their own licenses) that ship inside the launcher package.

## Team roles

- **Author / maintainer:** L3M-75 (repository owner) — writes and maintains the
  source code.
- **Reviewer:** L3M-75 — reviews changes before they are merged to the release
  branch.
- **Approver:** L3M-75 — approves each signing request for a release build.

All team members use multi-factor authentication (MFA) for both GitHub and
SignPath accounts.

## Privacy

The SixM Launcher does not collect or transmit personal data. It stores its
configuration (selected game folder, settings, favorites, display name, and an
optional Discord user ID entered by the user) locally on the user's PC. When
browsing or joining community servers, it connects to the server list and to
the server the user chooses, which necessarily see the user's IP address and
display name, as with any multiplayer game client.

## About SixM

SixM is an original, open-source multiplayer platform launcher for community
servers. A legitimate, up-to-date copy of the game is required; the launcher
only verifies that the game executable exists in the folder the user selects
and launches it. It contains no injection, no DRM bypass, and no modification
of game files, and it is not affiliated with or endorsed by Rockstar Games or
Take-Two Interactive.
