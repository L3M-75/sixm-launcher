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
const {
  parseLaunchArgs, readSharedConfig, readSbtConfig,
  resolveGameSelection, discoverGame, sbtConfigCandidates,
} = require('../src/core/discovery');

function tempDir() { return fs.mkdtempSync(path.join(os.tmpdir(), '6m-disc-')); }

test('parseLaunchArgs reads handoff args in both forms', () => {
  assert.deepStrictEqual(
    parseLaunchArgs(['--game-dir=C:\\Games\\SBT', '--server', '127.0.0.1:30120', '--ignored']),
    { gameDir: 'C:\\Games\\SBT', server: '127.0.0.1:30120' });
  assert.deepStrictEqual(parseLaunchArgs(['--game-dir']), {});
  assert.deepStrictEqual(parseLaunchArgs([]), {});
});

test('readSbtConfig reads paths.gameDir/larpExe from launcher-config.json', () => {
  const dir = tempDir();
  const file = path.join(dir, 'launcher-config.json');
  fs.writeFileSync(file, JSON.stringify({
    paths: { gameDir: 'D:\\SBT\\game', larpExe: 'D:\\SBT\\sbt.exe', dataDir: 'x' },
  }));
  const res = readSbtConfig({ SBT_LAUNCHER_CONFIG: file }, 'win32');
  assert.strictEqual(res.gameDir, 'D:\\SBT\\game');
  assert.strictEqual(res.sbtExe, 'D:\\SBT\\sbt.exe');
});

test('sbtConfigCandidates includes the Tauri app_config_dir locations', () => {
  const cands = sbtConfigCandidates({ APPDATA: 'C:\\Users\\x\\AppData\\Roaming' }, 'win32');
  assert.ok(cands.some((c) => c.includes('app.sbt.lowend')));
  assert.ok(cands.some((c) => c.endsWith('launcher-config.json')));
});

test('readSharedConfig reads the shared SixM/SBT config', () => {
  const dir = tempDir();
  const file = path.join(dir, 'shared-config.json');
  fs.writeFileSync(file, JSON.stringify({ gameDir: '/games/sbt', sbtExe: '/games/sbt/sbt.exe' }));
  const res = readSharedConfig({ SIXM_SHARED_CONFIG: file }, 'linux');
  assert.strictEqual(res.gameDir, '/games/sbt');
  assert.strictEqual(res.sbtExe, '/games/sbt/sbt.exe');
});

test('discovery precedence: arg > shared > sbt > saved > manual', () => {
  const arg = { gameDir: '/arg', server: 'h:1' };
  const shared = { gameDir: '/shared' };
  const sbt = { gameDir: '/sbt-game', sbtExe: '/sbt/sbt.exe' };
  const saved = { gameFolder: '/saved', gameExe: 'GTA5.exe', gameSource: 'manual' };

  assert.strictEqual(resolveGameSelection({ arg, shared, sbt, saved }).source, 'arg');
  assert.strictEqual(resolveGameSelection({ shared, sbt, saved }).gameFolder, '/shared');
  const fromSbt = resolveGameSelection({ sbt, saved });
  assert.strictEqual(fromSbt.source, 'sbt');
  assert.strictEqual(fromSbt.gameFolder, '/sbt-game');
  assert.strictEqual(fromSbt.gameExe, 'game_scarlett_master.exe');
  assert.strictEqual(fromSbt.launchExe, '/sbt/sbt.exe'); // Play launches via SBT
  assert.strictEqual(resolveGameSelection({ saved }).gameFolder, '/saved');
  assert.strictEqual(resolveGameSelection({}), null); // manual selection
});

test('discoverGame end-to-end from an SBT config file', () => {
  const dir = tempDir();
  const file = path.join(dir, 'launcher-config.json');
  fs.writeFileSync(file, JSON.stringify({
    paths: { gameDir: '/games/sbt', larpExe: '/opt/sbt/sbt.exe' },
  }));
  const sel = discoverGame({
    argv: [], env: { SBT_LAUNCHER_CONFIG: file, SIXM_SHARED_CONFIG: path.join(dir, 'none.json') },
    platform: 'linux', saved: null,
  });
  assert.strictEqual(sel.source, 'sbt');
  assert.strictEqual(sel.launchExe, '/opt/sbt/sbt.exe');
});
