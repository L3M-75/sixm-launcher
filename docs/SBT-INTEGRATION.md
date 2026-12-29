# SBT ⇄ SixM integration contract

Architecture: **SBT is the main launcher/game** (the translated-to-PC Xbox
game, `sbt-low-end`, whose launcher already has the game files path
configured). **SixM is the platform** that runs it and hosts the servers.
SixM therefore never forces a second manual game-folder selection when SBT
is present.

## How SixM finds the game (precedence)

1. **Launch arguments** (SBT → SixM handoff, see below).
2. **Shared config** `%APPDATA%\SixM\shared-config.json`
   (Linux: `$XDG_CONFIG_HOME/SixM/shared-config.json`, override with
   `SIXM_SHARED_CONFIG`).
3. **SBT launcher config** (read-only): `launcher-config.json` in the Tauri
   app config dir — `%APPDATA%\app.sbt.lowend\launcher-config.json`
   (legacy identifier `app.skuza.vodka` also checked; override with
   `SBT_LAUNCHER_CONFIG`). SixM reads `paths.gameDir` and `paths.larpExe`
   (the `sbt.exe` core) and never writes to SBT's files.
4. **SixM's saved config** (previous manual selection).
5. **Manual selection** (first-run setup; any game folder is accepted, the
   main executable is chosen from the `.exe` files found, `GTA5.exe`
   auto-picked when present).

When discovery succeeds, first-run setup is skipped, the game is shown as
**SBT**, and **Play launches via the SBT executable** (`paths.larpExe`).
A completed manual setup is never overridden by SBT rediscovery; only an
explicit handoff (args or shared config) replaces it.

## Launch-argument handoff (SBT → SixM)

```text
SixM.exe --game-dir "D:\SBT\game" --sbt-exe "D:\SBT\sbt.exe" --server 127.0.0.1:30120
```

| Argument | Meaning |
| --- | --- |
| `--game-dir <path>` | Game files folder (SBT's `paths.gameDir`) |
| `--game-exe <name>` | Main executable name inside the folder (default `game_scarlett_master.exe` for SBT) |
| `--sbt-exe <path>` | SBT executable Play should spawn (`sbt.exe`) |
| `--server <host:port>` | Server to preselect in the SixM server browser |

`--key=value` and `--key value` forms are both accepted.

## Shared config file

`%APPDATA%\SixM\shared-config.json` — plain JSON, all fields optional:

```json
{
  "gameDir": "D:\\SBT\\game",
  "gameExe": "game_scarlett_master.exe",
  "sbtExe": "D:\\SBT\\sbt.exe",
  "server": "127.0.0.1:30120"
}
```

SixM writes this file whenever its game selection changes, so SBT can read
the same selection back. Either side may update it; last writer wins.

## What a future SBT update needs to do

No SBT change is required for discovery (SixM reads the existing
`launcher-config.json`). For the full handoff, a future `sbt-low-end` update
should, when opening SixM from the SBT launcher:

1. Spawn `SixM.exe` with `--game-dir <paths.gameDir> --sbt-exe <paths.larpExe>`
   (plus `--server <host:port>` when joining a specific server), **or**
   write the shared config above before spawning plain `SixM.exe`.
2. Optionally read `%APPDATA%\SixM\shared-config.json` on startup to pick up
   a game folder the user selected inside SixM.

Nothing else: no registry keys, no modification of game files, and SixM
keeps working standalone (manual/GTA V selection) when SBT is absent.

---

## ملخص بالعربي

SBT هو اللانشر واللعبة الأساسية، وSixM هي المنصة اللي تشغّله وتستضيف
السيرفرات. عشان كذا SixM ما يطلب منك تختار مجلد اللعبة مرة ثانية إذا SBT
موجود: يقرأ مسار ملفات اللعبة من إعدادات SBT الحالية
(`launcher-config.json`، الحقلان `paths.gameDir` و`paths.larpExe`)، أو من
ملف إعدادات مشترك (`%APPDATA%\SixM\shared-config.json`)، أو من وسائط
التشغيل (`--game-dir` و`--sbt-exe` و`--server`). عندها يتخطى شاشة الإعداد،
ويعرض اللعبة باسم SBT، وزر اللعب يشغّل SBT نفسه. واختيار أي مجلد لعبة
ثاني يدويًا يظل متاحًا دائمًا ولا يمنع فتح اللانشر.
