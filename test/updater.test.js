/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, version 3. See the LICENSE file for details.
 */
'use strict';
/** FiveM-style updater tests: real HTTP update service, real files. */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFile } = require('node:child_process');
const {
  Updater, buildManifest, planUpdate, compareVersions, generateSigningKeys,
} = require('../src/core/updater');
const { makeUpdate } = require('../scripts/make-update');

const quiet = { log() {}, error() {} };
let tmp, updatesRoot, server, baseUrl;
const downloads = []; // paths the update service actually served

function writeTree(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
  }
}
function readTree(dir, rel) { return fs.readFileSync(path.join(dir, rel), 'utf8'); }

/** Minimal static update service (same layout as 6m-platform's). */
function serveStatic(root) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const file = path.join(root, decodeURIComponent(url.pathname));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); return res.end('not found');
    }
    if (url.pathname.includes('/files/')) downloads.push(url.pathname);
    res.writeHead(200, { 'Content-Type': url.pathname.endsWith('.json') ? 'application/json' : 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sixm-updater-'));
  updatesRoot = path.join(tmp, 'updates');
  server = serveStatic(updatesRoot);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});

function publish(channel, version, files, notes = '') {
  const dir = path.join(tmp, `release-${channel}-${version}`);
  fs.rmSync(dir, { recursive: true, force: true });
  writeTree(dir, files);
  return makeUpdate({ dir, out: updatesRoot, channel, version, notes });
}

test('version compare + plan diff (download/remove/unchanged)', () => {
  assert.equal(compareVersions('0.2.0', '0.1.9'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('0.9.0', '1.0.0'), -1);
  const manifest = { files: [
    { path: 'a.txt', size: 1, sha256: 'a'.repeat(64) },
    { path: 'b.txt', size: 1, sha256: 'b'.repeat(64) },
  ] };
  const plan = planUpdate({ 'a.txt': 'a'.repeat(64), 'b.txt': 'c'.repeat(64), 'old.txt': 'd'.repeat(64) }, manifest);
  assert.deepEqual(plan.download.map((f) => f.path), ['b.txt']);
  assert.deepEqual(plan.remove, ['old.txt']);
  assert.deepEqual(plan.unchanged.map((f) => f.path), ['a.txt']);
});

test('fresh install downloads everything, then v2 downloads only changed/new, removes deleted', async () => {
  publish('stable', '1.0.0', {
    'SixM.exe': 'exe-v1', 'data/core.txt': 'core-v1', 'data/keep.txt': 'same', 'old.txt': 'gone-soon',
  }, 'First release');
  const install = path.join(tmp, 'install-main');
  const up = new Updater({ installDir: install, baseUrl, channel: 'stable', logger: quiet });

  downloads.length = 0;
  const r1 = await up.update();
  assert.equal(r1.ok, true);
  assert.equal(r1.version, '1.0.0');
  assert.equal(downloads.length, 4);
  assert.equal(readTree(install, 'data/core.txt'), 'core-v1');
  assert.equal(up.status().lastNotes, 'First release');

  // Up to date: no download at all.
  downloads.length = 0;
  const again = await up.update();
  assert.equal(again.updateAvailable, false);
  assert.equal(downloads.length, 0);

  // v2: one changed, one new, one removed, two unchanged.
  publish('stable', '2.0.0', {
    'SixM.exe': 'exe-v1', 'data/core.txt': 'core-v2', 'data/keep.txt': 'same', 'data/new.txt': 'brand-new',
  }, 'Second release');
  downloads.length = 0;
  const progress = [];
  const r2 = await up.update((p) => progress.push(p));
  assert.equal(r2.ok, true);
  assert.equal(r2.version, '2.0.0');
  assert.equal(r2.previousVersion, '1.0.0');
  assert.deepEqual(downloads.sort(), ['/stable/files/data/core.txt', '/stable/files/data/new.txt']);
  assert.equal(readTree(install, 'data/core.txt'), 'core-v2');
  assert.equal(readTree(install, 'data/new.txt'), 'brand-new');
  assert.equal(fs.existsSync(path.join(install, 'old.txt')), false);
  assert.equal(readTree(install, 'data/keep.txt'), 'same');
  assert.ok(progress.some((p) => p.phase === 'downloading' && p.bytesTotal > 0));
  assert.equal(up.status().history.length, 2);

  // Rollback restores v1 exactly (changed back, new removed, deleted back).
  const rb = up.rollback();
  assert.equal(rb.ok, true);
  assert.equal(rb.version, '1.0.0');
  assert.equal(readTree(install, 'data/core.txt'), 'core-v1');
  assert.equal(fs.existsSync(path.join(install, 'data/new.txt')), false);
  assert.equal(readTree(install, 'old.txt'), 'gone-soon');
  assert.equal(readTree(install, 'SixM.exe'), 'exe-v1');
});

test('corrupted download is rejected and install stays on current version', async () => {
  const install = path.join(tmp, 'install-corrupt');
  const up = new Updater({ installDir: install, baseUrl, channel: 'stable', logger: quiet });
  publish('stable', '2.0.0', { 'a.txt': 'good-v2' }, 'v2');
  // Install v2 cleanly first via a fresh publish of v1 then v2 is overkill;
  // instead: install current (2.0.0), then publish 3.0.0 and corrupt its file.
  const first = await up.update();
  assert.equal(first.version, '2.0.0');
  publish('stable', '3.0.0', { 'a.txt': 'good-v3', 'b.txt': 'bee' }, 'v3');
  fs.writeFileSync(path.join(updatesRoot, 'stable', 'files', 'a.txt'), 'TAMPERED');
  await assert.rejects(() => up.update(), /failed verification/);
  assert.equal(up.status().version, '2.0.0');
  assert.equal(readTree(install, 'a.txt'), 'good-v2');
  assert.equal(fs.existsSync(path.join(install, 'b.txt')), false);
  // Repair the file: update now succeeds (retry path).
  fs.writeFileSync(path.join(updatesRoot, 'stable', 'files', 'a.txt'), 'good-v3');
  const fixed = await up.update();
  assert.equal(fixed.version, '3.0.0');
  assert.equal(readTree(install, 'b.txt'), 'bee');
});

test('channels: canary gets canary build, stable stays on stable; offline check is graceful', async () => {
  publish('stable', '3.0.0', { 'a.txt': 'stable-build' });
  publish('canary', '3.1.0-canary', { 'a.txt': 'canary-build' }, 'Early build');
  const canaryInstall = path.join(tmp, 'install-canary');
  const canary = new Updater({ installDir: canaryInstall, baseUrl, channel: 'canary', logger: quiet });
  const rc = await canary.update();
  assert.equal(rc.version, '3.1.0-canary');
  assert.equal(readTree(canaryInstall, 'a.txt'), 'canary-build');

  const stableInstall = path.join(tmp, 'install-stable2');
  const stable = new Updater({ installDir: stableInstall, baseUrl, channel: 'stable', logger: quiet });
  const rs = await stable.update();
  assert.equal(rs.version, '3.0.0');
  assert.equal(readTree(stableInstall, 'a.txt'), 'stable-build');

  const offline = new Updater({
    installDir: path.join(tmp, 'install-offline'),
    baseUrl: 'http://127.0.0.1:1', channel: 'stable', logger: quiet,
  });
  const check = await offline.check();
  assert.equal(check.ok, false);
  assert.match(check.error, /keep playing offline/);
});

test('signed manifests: valid signature accepted, unsigned/tampered refused when key configured', async () => {
  const keys = generateSigningKeys();
  const dir = path.join(tmp, 'release-signed');
  writeTree(dir, { 'a.txt': 'signed-build' });
  makeUpdate({ dir, out: updatesRoot, channel: 'stable', version: '4.0.0', notes: 'signed', signKeyPem: keys.privateKeyPem });

  const install = path.join(tmp, 'install-signed');
  const up = new Updater({ installDir: install, baseUrl, channel: 'stable', publicKeyPem: keys.publicKeyPem, logger: quiet });
  const ok = await up.update();
  assert.equal(ok.version, '4.0.0');

  // Tamper with the manifest after signing -> refused.
  const manifestPath = path.join(updatesRoot, 'stable', 'manifest.json');
  const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  m.version = '9.9.9';
  fs.writeFileSync(manifestPath, JSON.stringify(m));
  const refused = await up.check();
  assert.equal(refused.ok, false);
  assert.match(refused.error, /signature/);

  // Unsigned manifest + key configured -> refused.
  publish('stable', '4.0.1', { 'a.txt': 'unsigned' });
  const refused2 = await up.check();
  assert.equal(refused2.ok, false);
  assert.match(refused2.error, /signature/);
});

test('bootstrapper: staged pending update swaps in after launcher exit', async () => {
  publish('stable', '5.0.0', { 'SixM.exe': 'exe-v5', 'data.txt': 'five' }, 'v5');
  const install = path.join(tmp, 'install-boot');
  writeTree(install, { 'SixM.exe': 'exe-old' });
  const up = new Updater({ installDir: install, baseUrl, channel: 'stable', logger: quiet });
  const staged = await up.stageForBootstrapper();
  assert.equal(staged.pendingRestart, true);
  // Not applied yet: running exe untouched.
  assert.equal(readTree(install, 'SixM.exe'), 'exe-old');
  assert.equal(up.status().pendingRestart, true);

  await new Promise((resolve, reject) => {
    execFile(process.execPath,
      [path.join(__dirname, '..', 'scripts', 'bootstrapper.js'), '--install', install, '--channel', 'stable'],
      (err, stdout) => (err ? reject(err) : (assert.match(stdout, /applied pending update/), resolve())));
  });
  assert.equal(readTree(install, 'SixM.exe'), 'exe-v5');
  assert.equal(readTree(install, 'data.txt'), 'five');
  assert.equal(new Updater({ installDir: install, baseUrl, logger: quiet }).status().version, '5.0.0');
});

test('make-update CLI publishes a manifest the updater accepts', async () => {
  const dir = path.join(tmp, 'release-cli');
  writeTree(dir, { 'x.txt': 'cli' });
  await new Promise((resolve, reject) => {
    execFile(process.execPath,
      [path.join(__dirname, '..', 'scripts', 'make-update.js'),
        '--channel', 'canary', '--version', '6.0.0', '--dir', dir,
        '--out', updatesRoot, '--notes', 'CLI release'],
      (err, stdout) => (err ? reject(err) : (assert.match(stdout, /Published SixM 6\.0\.0/), resolve())));
  });
  const manifest = buildManifest({ dir, channel: 'canary', version: '6.0.0' });
  assert.equal(manifest.files[0].path, 'x.txt');
  const up = new Updater({ installDir: path.join(tmp, 'install-cli'), baseUrl, channel: 'canary', logger: quiet });
  const check = await up.check();
  assert.equal(check.ok, true);
  assert.equal(check.version, '6.0.0');
  assert.equal(check.notes, 'CLI release');
});
