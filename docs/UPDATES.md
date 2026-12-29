# SixM Updates — how they work & how to publish one

SixM updates work the way players know from FiveM: when the launcher opens
it checks the update service, shows the updating screen with progress,
downloads **only the files that changed**, verifies every file, applies the
update, and restarts into the new version. Server content works the same
way: resource files are cached locally and only changed ones download again
when you join a server.

## For players

- **Automatic (default):** on launch, if an update exists on your channel,
  the updating screen appears, downloads with a progress bar (speed + ETA),
  and offers **Restart SixM** when done. If you're offline, the launcher
  says so and lets you keep playing — it retries next launch.
- **Manual:** Downloads tab → **Check for updates** → **Download & install**.
  Settings also has a check button.
- **Channels:** Settings → Update channel → **Stable** (normal releases) or
  **Canary** (early builds, like FiveM's canary). Switching channels checks
  that channel immediately.
- **What's new:** release notes from the update appear in Downloads and on
  the Play page. Update history is listed in Downloads.
- **Rollback:** Downloads → **Roll back to vX** restores the previous
  version (kept locally after every update). A corrupted download is
  rejected before anything is applied — your current version is never left
  half-updated.
- **Content cache:** joining a server downloads its resource files once;
  next time, unchanged files come from the local cache (you'll see
  "Content cache: N hit(s), M downloaded" in the connect status).

## For the owner: publish an update

An update is just static files, so it can be hosted anywhere:

```
<updates-root>/
  stable/manifest.json          <- version, notes, file list + SHA-256
  stable/files/<release files>  <- the build itself
  canary/manifest.json
  canary/files/...
```

1. **Build** the release into a folder (e.g. `./release` containing the
   launcher/client files for this version).
2. **Generate the manifest + copy files** into the updates root:

   ```bash
   cd 6m-launcher
   npm run make-update -- --channel stable --version 0.2.0 \
       --dir ./release --out ../6m-platform/updates \
       --notes "What's new in this version…"
   ```

   Use `--channel canary` for early builds. Players only download files
   whose hash changed, so publish the full folder every time — the diffing
   is automatic.
3. **Serve it.** Either run the bundled update service:

   ```bash
   cd 6m-platform
   npm run start:updates        # http://0.0.0.0:30111, root ./updates
   ```

   or upload the updates root to any static host / CDN / GitHub Releases
   and point the launcher's `updateUrl` config at it. No server code is
   required — manifests are fetched with no-cache, files are immutable.
4. **Players get it** on next launch (auto) or via Check for updates.

### Signing (recommended before going public)

Manifests are hash-verified by default. For authenticity, sign them:

```bash
npm run make-update -- --gen-keys     # once: creates private + public key
npm run make-update -- --channel stable --version 0.2.0 --dir ./release \
    --out ../6m-platform/updates --notes "…" \
    --sign-key ./sixm-update-private.pem
```

Keep `sixm-update-private.pem` secret. Ship the public key in the launcher
(`Updater` `publicKeyPem` option); once configured, unsigned or tampered
manifests are refused.

### Rollback / bad release

- Players: Downloads → Roll back (previous version is kept locally).
- Owner: re-publish the previous build as a new higher version, or point
  the channel manifest back — clients diff by hash either way.

### Windows note: updating the running .exe

A running Windows executable cannot overwrite itself. Content/client files
apply in-process; when the launcher `.exe` itself changes, the launcher
downloads + verifies into staging, writes a pending descriptor, starts the
small bootstrapper stub (`scripts/bootstrapper.js`, packaged as a standalone
exe in the Windows build), and exits. The stub waits for the launcher to
close, swaps files atomically (with rollback), and relaunches. This logic
is implemented and tested; final verification needs a real Windows build.

## Honest limits (current phase)

- No code-signing certificate yet — Windows SmartScreen will warn on the
  installer until one is bought and applied in the build pipeline.
- The update service is static hosting; a public launch wants a CDN +
  HTTPS domain in front of it (the launcher accepts any `updateUrl`).
- Delta/binary patching is per-file, not per-byte: a changed large file
  re-downloads whole (same trade-off FiveM's cache makes for most files).

---

## ملخص بالعربي

التحديثات تشتغل زي FiveM بالضبط: أول ما يفتح اللانشر يفحص خدمة
التحديثات، وإذا فيه تحديث تطلع شاشة التحديث مع شريط تقدم، وينزّل بس
الملفات اللي تغيّرت، ويتحقق منها، ويثبّتها، ويطلب إعادة تشغيل. وفيه
قناتين: Stable للنسخ الرسمية وCanary للنسخ المبكرة (من الإعدادات).
وملفات السيرفرات (الموارد) تنحفظ في كاش محلي، فما تنزّل مرة ثانية إلا
إذا تغيّرت. وإذا خرب التنزيل أو انقطع النت، نسختك الحالية ما تتأثر،
وتقدر ترجع للنسخة اللي قبلها من صفحة Downloads.

لنشر تحديث جديد: جهّز مجلد النسخة، وشغّل أمر `make-update` اللي فوق
برقم النسخة وملاحظاتها، وبعدها شغّل خدمة التحديثات أو ارفع الملفات
لأي استضافة ثابتة — واللاعبين يوصلهم التحديث تلقائيًا عند فتح اللانشر.
