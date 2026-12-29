/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, version 3. See the LICENSE file for details.
 */
'use strict';
/**
 * Game auto-discovery. SBT is the main launcher/game; SixM is the platform
 * that runs it and hosts servers. When SBT is already installed and its game
 * files path is configured there, SixM must not ask the user to select the
 * folder a second time.
 *
 * Precedence: launch arguments > shared config > SBT launcher config >
 * SixM's own saved config > manual selection. See docs/SBT-INTEGRATION.md.
 */
const fs = require('node:fs');
const path = require('node:path');

const SBT_GAME_EXE = 'game_scarlett_master.exe';
const SBT_CORE_EXES = ['sbt.exe', 'vodka.exe'];
const SBT_LAUNCHER_EXES = ['SBT-Launcher.exe', 'vodka-launcher.exe'];

/** Parse --game-dir / --game-exe / --sbt-exe / --server launch arguments. */
function parseLaunchArgs(argv) {
  const out = {};
  const list = Array.isArray(argv) ? argv : [];
  const take = (i, inline) => (inline !== undefined ? inline : list[i + 1]);
  for (let i = 0; i < list.length; i++) {
    const arg = String(list[i]);
    const m = arg.match(/^--(game-dir|game-exe|sbt-exe|server)(?:=(.*))?$/);
    if (!m) continue;
    const value = take(i, m[2]);
    if (value === undefined || String(value).startsWith('--')) continue;
    if (m[2] === undefined) i++;
    const key = { 'game-dir': 'gameDir', 'game-exe': 'gameExe', 'sbt-exe': 'sbtExe', server: 'server' }[m[1]];
    out[key] = String(value);
  }
  return out;
}

/** Shared config location both SixM and SBT can read/write. */
function sharedConfigPath(env = process.env, platform = process.platform) {
  if (env.SIXM_SHARED_CONFIG) return env.SIXM_SHARED_CONFIG;
  if (platform === 'win32') {
    const base = env.APPDATA || env.LOCALAPPDATA;
    return base ? path.win32.join(base, 'SixM', 'shared-config.json') : null;
  }
  const base = env.XDG_CONFIG_HOME || (env.HOME ? path.join(env.HOME, '.config') : null);
  return base ? path.join(base, 'SixM', 'shared-config.json') : null;
}

function readJsonFile(file, fsImpl = fs) {
  try {
    return JSON.parse(fsImpl.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch { return null; }
}

/** Shared config: { gameDir, gameExe, sbtExe, server } (all optional). */
function readSharedConfig(env = process.env, platform = process.platform, fsImpl = fs) {
  const file = sharedConfigPath(env, platform);
  if (!file) return null;
  const data = readJsonFile(file, fsImpl);
  if (!data || typeof data !== 'object') return null;
  const pick = (k) => (typeof data[k] === 'string' && data[k] ? data[k] : null);
  const out = { gameDir: pick('gameDir'), gameExe: pick('gameExe'),
    sbtExe: pick('sbtExe'), server: pick('server') };
  return (out.gameDir || out.sbtExe) ? out : null;
}

/** Candidate locations of SBT's launcher-config.json (read-only for SixM). */
function sbtConfigCandidates(env = process.env, platform = process.platform) {
  const out = [];
  if (env.SBT_LAUNCHER_CONFIG) out.push(env.SBT_LAUNCHER_CONFIG);
  if (platform === 'win32') {
    // Tauri app_config_dir for identifier app.sbt.lowend (legacy: app.skuza.vodka).
    for (const base of [env.APPDATA, env.LOCALAPPDATA]) {
      if (!base) continue;
      out.push(path.win32.join(base, 'app.sbt.lowend', 'launcher-config.json'));
      out.push(path.win32.join(base, 'app.skuza.vodka', 'launcher-config.json'));
    }
  } else {
    const cfg = env.XDG_CONFIG_HOME || (env.HOME ? path.join(env.HOME, '.config') : null);
    if (cfg) {
      out.push(path.join(cfg, 'app.sbt.lowend', 'launcher-config.json'));
      out.push(path.join(cfg, 'vodka', 'launcher-config.json'));
    }
  }
  return out;
}

/**
 * Read SBT's launcher config: { paths: { gameDir, larpExe, ... } }.
 * Returns { gameDir, sbtExe } or null. Never writes to SBT's files.
 */
function readSbtConfig(env = process.env, platform = process.platform, fsImpl = fs) {
  for (const file of sbtConfigCandidates(env, platform)) {
    const data = readJsonFile(file, fsImpl);
    const paths = data && typeof data === 'object' ? data.paths : null;
    if (!paths || typeof paths !== 'object') continue;
    const gameDir = typeof paths.gameDir === 'string' && paths.gameDir ? paths.gameDir : null;
    const sbtExe = typeof paths.larpExe === 'string' && paths.larpExe ? paths.larpExe : null;
    if (gameDir || sbtExe) return { gameDir, sbtExe, configPath: file };
  }
  return null;
}

function baseName(p) { return p ? String(p).split(/[\\/]/).pop() : ''; }

/**
 * Normalize one discovery source into a selection:
 * { gameFolder, gameExe, launchExe, source, server }.
 * launchExe is what Play spawns (the SBT executable when SBT is the game).
 */
function toSelection(src, source) {
  if (!src) return null;
  const gameFolder = src.gameDir || src.gameFolder || null;
  const sbtExe = src.sbtExe || src.launchExe || null;
  if (!gameFolder && !sbtExe) return null;
  let gameExe = src.gameExe ? baseName(src.gameExe) : '';
  if (!gameExe && source === 'sbt') gameExe = SBT_GAME_EXE;
  return {
    gameFolder: gameFolder || '',
    gameExe,
    launchExe: sbtExe || '',
    source,
    server: src.server || null,
  };
}

/**
 * Resolve the game selection by precedence:
 * launch args > shared config > SBT config > saved SixM config > manual (null).
 */
function resolveGameSelection({ arg, args, shared, sbt, saved } = {}) {
  return toSelection(arg || args, 'arg')
    || toSelection(shared, 'shared')
    || toSelection(sbt, 'sbt')
    || (saved && saved.gameFolder
      ? { gameFolder: saved.gameFolder, gameExe: saved.gameExe || '',
          launchExe: saved.launchExe || '', source: saved.gameSource || 'manual',
          server: null }
      : null);
}

/** Full discovery pass (main process / dev server). */
function discoverGame({ argv = [], env = process.env, platform = process.platform,
  saved = null, fsImpl = fs } = {}) {
  return resolveGameSelection({
    args: parseLaunchArgs(argv),
    shared: readSharedConfig(env, platform, fsImpl),
    sbt: readSbtConfig(env, platform, fsImpl),
    saved,
  });
}

module.exports = {
  parseLaunchArgs, sharedConfigPath, readSharedConfig,
  sbtConfigCandidates, readSbtConfig, resolveGameSelection, discoverGame,
  SBT_GAME_EXE, SBT_CORE_EXES, SBT_LAUNCHER_EXES,
};
