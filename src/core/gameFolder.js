/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, version 3. See the LICENSE file for details.
 */
'use strict';
/**
 * Game-folder detection for the SixM launcher.
 * The user may select any game folder: we list the .exe files in it and let
 * them choose the main executable (GTA5.exe is auto-picked when present, as
 * SixM multiplayer servers require GTA V). Selecting another game never
 * blocks opening/browsing/settings — it only adds a non-blocking note.
 * No DRM bypass, no modification of game files — we only check which
 * executables exist so Play can launch the chosen one.
 */
const fs = require('node:fs');
const path = require('node:path');

const GAME_EXECUTABLES = ['GTA5.exe'];
const OPTIONAL_MARKERS = ['PlayGTAV.exe', 'update', 'x64'];
const NON_GTA_NOTE = 'Note: SixM multiplayer servers require GTA V. ' +
  'You can still open SixM, browse servers and launch this game with Play.';
// Helpers/installers that are rarely the main game executable: listed last.
const UTILITY_EXE = /^(unins|uninstall|setup|install|crash|dxsetup|vcredist|dotnet|redist)/i;

function sortExecutables(names) {
  return [...names].sort((a, b) => {
    const rank = (n) => (n.toLowerCase() === 'gta5.exe' ? 0 : UTILITY_EXE.test(n) ? 2 : 1);
    return rank(a) - rank(b) || a.localeCompare(b);
  });
}

/**
 * Inspect a candidate game folder.
 * @param {string} dir path chosen by the user
 * @param {object} [fsImpl] injectable fs for tests (statSync/readdirSync)
 * @param {string} [chosenExe] executable name the user picked, if any
 * @returns {{ok:boolean, dir:string|null, exePath:string|null, exeName:string|null,
 *   executables:string[], isGtaV:boolean, errors:string[], warnings:string[], note:string|null}}
 *   ok=true means the folder is usable and the launcher may proceed; only a
 *   missing/unreadable folder is an error.
 */
function validateGameFolder(dir, fsImpl = fs, chosenExe = null) {
  const result = { ok: false, dir: null, exePath: null, exeName: null,
    executables: [], isGtaV: false, errors: [], warnings: [], note: null };

  if (!dir || typeof dir !== 'string' || !dir.trim()) {
    result.errors.push('No folder selected.');
    return result;
  }
  const clean = dir.trim();
  result.dir = clean;

  let stat;
  try { stat = fsImpl.statSync(clean); } catch {
    result.errors.push('Folder does not exist: ' + clean);
    return result;
  }
  if (!stat.isDirectory()) {
    result.errors.push('Selected path is not a folder: ' + clean);
    return result;
  }
  let entries;
  try { entries = fsImpl.readdirSync(clean); } catch (err) {
    result.errors.push('Cannot read folder: ' + err.message);
    return result;
  }
  const names = entries.map(String);
  const lower = new Map(names.map((e) => [e.toLowerCase(), e]));
  result.executables = sortExecutables(names.filter((e) => /\.exe$/i.test(e)));

  // Pick: user's choice > GTA5.exe > first non-utility exe > any exe.
  let exeName = null;
  if (chosenExe && lower.has(String(chosenExe).toLowerCase()) &&
      /\.exe$/i.test(String(chosenExe))) {
    exeName = lower.get(String(chosenExe).toLowerCase());
  } else if (lower.has('gta5.exe')) {
    exeName = lower.get('gta5.exe');
  } else if (result.executables.length) {
    exeName = result.executables[0];
  }

  if (!exeName) {
    result.warnings.push('No .exe file found in this folder — Play will not ' +
      'launch anything until you select a folder containing a game executable.');
    result.note = NON_GTA_NOTE;
    result.ok = true; // never block opening the launcher
    return result;
  }
  result.exeName = exeName;
  result.exePath = path.join(clean, exeName);
  result.isGtaV = exeName.toLowerCase() === 'gta5.exe';
  if (result.isGtaV) {
    for (const marker of OPTIONAL_MARKERS) {
      if (!lower.has(marker.toLowerCase())) {
        result.warnings.push('Optional marker missing: ' + marker + ' (installation may be incomplete).');
      }
    }
  } else {
    result.note = NON_GTA_NOTE;
  }
  result.ok = true;
  return result;
}

module.exports = { validateGameFolder, GAME_EXECUTABLES, NON_GTA_NOTE };
