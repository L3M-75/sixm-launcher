/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, version 3. See the LICENSE file for details.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validateGameFolder } = require('../src/core/gameFolder');
const { mergeConfig, DEFAULT_CONFIG } = require('../src/core/config');
const { SAMPLE_SERVERS, filterServers, toggleFavorite, parseDirectConnect, makeCustomServer } = require('../src/core/servers');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), '6m-test-'));
}

test('validateGameFolder accepts a folder containing GTA5.exe', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'GTA5.exe'), 'fake');
  fs.writeFileSync(path.join(dir, 'PlayGTAV.exe'), 'fake');
  fs.mkdirSync(path.join(dir, 'update'));
  fs.mkdirSync(path.join(dir, 'x64'));
  const res = validateGameFolder(dir);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.exePath, path.join(dir, 'GTA5.exe'));
  assert.deepStrictEqual(res.warnings, []);
});

test('validateGameFolder is case-insensitive and warns on missing markers', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'gta5.EXE'), 'fake');
  const res = validateGameFolder(dir);
  assert.strictEqual(res.ok, true);
  assert.ok(res.warnings.length >= 1);
});

test('validateGameFolder accepts a non-GTA game folder (non-blocking note)', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'OtherGame.exe'), 'fake');
  const res = validateGameFolder(dir);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.isGtaV, false);
  assert.strictEqual(res.exeName, 'OtherGame.exe');
  assert.strictEqual(res.exePath, path.join(dir, 'OtherGame.exe'));
  assert.match(res.note, /multiplayer servers require GTA V/);
});

test('validateGameFolder lists executables and honors the chosen one', () => {
  const dir = tempDir();
  for (const n of ['Game.exe', 'Editor.exe', 'unins000.exe', 'readme.txt']) {
    fs.writeFileSync(path.join(dir, n), 'fake');
  }
  const auto = validateGameFolder(dir);
  assert.deepStrictEqual(auto.executables, ['Editor.exe', 'Game.exe', 'unins000.exe']);
  const chosen = validateGameFolder(dir, undefined, 'game.EXE');
  assert.strictEqual(chosen.exeName, 'Game.exe');
  assert.strictEqual(chosen.isGtaV, false);
});

test('validateGameFolder auto-picks GTA5.exe over other executables', () => {
  const dir = tempDir();
  for (const n of ['PlayGTAV.exe', 'GTA5.exe', 'Other.exe']) {
    fs.writeFileSync(path.join(dir, n), 'fake');
  }
  fs.mkdirSync(path.join(dir, 'update'));
  fs.mkdirSync(path.join(dir, 'x64'));
  const res = validateGameFolder(dir);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.isGtaV, true);
  assert.strictEqual(res.exeName, 'GTA5.exe');
  assert.strictEqual(res.note, null);
  assert.deepStrictEqual(res.warnings, []);
});

test('validateGameFolder accepts folder without any exe but warns (never blocks)', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'readme.txt'), 'hi');
  const res = validateGameFolder(dir);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.exePath, null);
  assert.deepStrictEqual(res.executables, []);
  assert.match(res.warnings[0], /No \.exe file found/);
});

test('validateGameFolder rejects empty, missing, and file paths', () => {
  assert.strictEqual(validateGameFolder('').ok, false);
  assert.strictEqual(validateGameFolder(null).ok, false);
  assert.strictEqual(validateGameFolder('/definitely/not/here/6m').ok, false);
  const dir = tempDir();
  const file = path.join(dir, 'GTA5.exe');
  fs.writeFileSync(file, 'fake');
  assert.strictEqual(validateGameFolder(file).ok, false);
});

test('mergeConfig returns defaults for garbage and merges valid values', () => {
  assert.deepStrictEqual(mergeConfig(null), JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
  assert.deepStrictEqual(mergeConfig('nope'), JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
  const merged = mergeConfig({
    gameFolder: 'C:/Games/GTA V',
    gameExe: 'GTA5.exe',
    setupComplete: true,
    settings: { quality: 'ultra', masterVolume: 250, language: 'ar', fpsCap: 144 },
    profile: { name: '  Add  ' },
    favorites: ['sample-1', 42],
  });
  assert.strictEqual(merged.gameFolder, 'C:/Games/GTA V');
  assert.strictEqual(merged.gameExe, 'GTA5.exe');
  assert.strictEqual(merged.setupComplete, true);
  assert.strictEqual(merged.settings.quality, 'ultra');
  assert.strictEqual(merged.settings.masterVolume, 100); // clamped
  assert.strictEqual(merged.settings.language, 'ar');
  assert.strictEqual(merged.settings.fpsCap, 144);
  assert.strictEqual(merged.profile.name, 'Add');
  assert.deepStrictEqual(merged.favorites, ['sample-1']);
  // untouched defaults survive
  assert.strictEqual(merged.settings.resolution, DEFAULT_CONFIG.settings.resolution);
});

test('filterServers filters by mode, query, favorites and sorts', () => {
  const rp = filterServers(SAMPLE_SERVERS, { mode: 'roleplay' });
  assert.ok(rp.length >= 2 && rp.every((s) => s.mode === 'roleplay'));
  assert.ok(rp[0].players >= rp[1].players); // default sort: players desc

  const favs = filterServers(SAMPLE_SERVERS, { mode: 'favorites', favorites: ['sample-2'] });
  assert.deepStrictEqual(favs.map((s) => s.id), ['sample-2']);

  const q = filterServers(SAMPLE_SERVERS, { query: 'drift' });
  assert.ok(q.some((s) => s.id === 'sample-3'));

  const byPing = filterServers(SAMPLE_SERVERS, { sort: 'ping' });
  assert.ok(byPing[0].ping <= byPing[byPing.length - 1].ping);

  const hideFull = filterServers(
    [{ id: 'a', name: 'Full', host: 'h', port: 1, mode: 'freeroam', players: 64, maxPlayers: 64, ping: 1, tags: [] }],
    { hideFull: true }
  );
  assert.strictEqual(hideFull.length, 0);
});

test('toggleFavorite adds and removes', () => {
  assert.deepStrictEqual(toggleFavorite([], 'x'), ['x']);
  assert.deepStrictEqual(toggleFavorite(['x', 'y'], 'x'), ['y']);
});

test('parseDirectConnect parses host and host:port, rejects garbage', () => {
  assert.deepStrictEqual(parseDirectConnect('203.0.113.10:30120'), { ok: true, host: '203.0.113.10', port: 30120 });
  assert.deepStrictEqual(parseDirectConnect('play.example.com'), { ok: true, host: 'play.example.com', port: 30120 });
  assert.strictEqual(parseDirectConnect('').ok, false);
  assert.strictEqual(parseDirectConnect('bad host!').ok, false);
  assert.strictEqual(parseDirectConnect('host:99999').ok, false);
  assert.strictEqual(parseDirectConnect('host:0').ok, false);
});

test('makeCustomServer builds a persistable entry', () => {
  const s = makeCustomServer('203.0.113.10', 30120);
  assert.strictEqual(s.id, 'custom-203.0.113.10-30120');
  assert.strictEqual(s.sample, false);
});
