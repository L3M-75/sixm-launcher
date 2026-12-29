/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, version 3. See the LICENSE file for details.
 */
'use strict';
/**
 * 6M launcher — Electron main process (phase 2: live master list + real server session).
 * Original implementation. Launches the user's legitimate game executable;
 * no injection, no DRM bypass, no modification of game files.
 */
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { validateGameFolder } = require('./core/gameFolder');
const { mergeConfig } = require('./core/config');
const { SAMPLE_SERVERS, parseDirectConnect, makeCustomServer } = require('./core/servers');
const { listServers, LauncherSession } = require('./core/session');
const { UpdateService, defaultInstallDir } = require('./core/updateService');
const { discoverGame, sharedConfigPath } = require('./core/discovery');
const { HostManager } = require('./core/hostServer');

let session = null;
let updates = null;
let host = null;
function hostManager() {
  if (!host) host = new HostManager({ baseDir: app.getPath('userData') });
  return host;
}
function services() {
  if (!session) {
    session = new LauncherSession({ cacheDir: path.join(app.getPath('userData'), 'cache') });
    updates = new UpdateService({
      installDir: defaultInstallDir(app.getPath('userData')),
      getConfig: loadConfig,
    });
  }
  return { session, updates };
}

function configPath() {
  return path.join(app.getPath('userData'), '6m-config.json');
}

function loadConfig() {
  try {
    return mergeConfig(JSON.parse(fs.readFileSync(configPath(), 'utf8')));
  } catch {
    return mergeConfig(null);
  }
}

function saveConfig(cfg) {
  const merged = mergeConfig(cfg);
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(merged, null, 2));
  writeSharedConfig(merged);
  return merged;
}

// Shared config both SixM and SBT can read (docs/SBT-INTEGRATION.md).
function writeSharedConfig(cfg) {
  try {
    const file = sharedConfigPath();
    if (!file || !cfg.gameFolder) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      gameDir: cfg.gameFolder,
      gameExe: cfg.gameExe || undefined,
      sbtExe: cfg.launchExe || undefined,
    }, null, 2));
  } catch { /* shared config is best-effort, never block the launcher */ }
}

// Auto-discovery: launch args > shared config > SBT config > saved > manual.
// Applies on first run, and whenever SBT hands off via args/shared config;
// a completed manual setup is never overridden by SBT rediscovery.
function discoverAndApply() {
  const cfg = loadConfig();
  const sel = discoverGame({ argv: process.argv.slice(1), saved: cfg });
  if (!sel) return { config: cfg, discovery: null };
  const forced = sel.source === 'arg' || sel.source === 'shared';
  if (cfg.setupComplete && !forced) return { config: cfg, discovery: null };
  if (sel.gameFolder) cfg.gameFolder = sel.gameFolder;
  if (sel.gameExe) cfg.gameExe = sel.gameExe;
  if (sel.launchExe) cfg.launchExe = sel.launchExe;
  cfg.gameSource = sel.source;
  if (cfg.gameFolder || cfg.launchExe) cfg.setupComplete = true;
  return { config: saveConfig(cfg), discovery: sel };
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#0a0a0b',
    title: 'SixM',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.maximize();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  ipcMain.handle('config:get', () => loadConfig());
  ipcMain.handle('game:discover', () => discoverAndApply());
  ipcMain.handle('config:save', (_e, cfg) => saveConfig(cfg));
  ipcMain.handle('servers:sample', () => SAMPLE_SERVERS);
  // Live list from the master server; labeled samples only when unreachable.
  ipcMain.handle('servers:list', () => listServers(loadConfig().masterUrl));
  ipcMain.handle('server:connect', async (_e, payload) => {
    try {
      return await services().session.connect({
        host: payload.host, port: payload.port, name: payload.name,
        playerName: loadConfig().profile.name,
        discordId: loadConfig().profile.discordId,
      });
    } catch (err) {
      return { ok: false, message: err.message, rejection: err.rejection || null };
    }
  });
  ipcMain.handle('server:disconnect', () => { services().session.disconnect(); return { ok: true }; });
  ipcMain.handle('server:session', () => services().session.status());
  // Host-a-server mode (bundled server core, runs on this PC).
  ipcMain.handle('host:start', (_e, opts) => hostManager().start({
    ...opts, masterUrl: loadConfig().masterUrl,
  }));
  ipcMain.handle('host:stop', () => hostManager().stop());
  ipcMain.handle('host:status', () => hostManager().status());
  ipcMain.handle('host:command', (_e, line) => hostManager().command(line));

  ipcMain.handle('folder:pick', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Select your game files folder',
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('folder:validate', (_e, dir, exe) => validateGameFolder(dir, undefined, exe || null));

  ipcMain.handle('server:direct', (_e, input) => {
    const parsed = parseDirectConnect(input);
    if (!parsed.ok) return parsed;
    return { ok: true, server: makeCustomServer(parsed.host, parsed.port) };
  });

  ipcMain.handle('game:play', (_e, payload) => {
    const cfg = loadConfig();
    const check = validateGameFolder(cfg.gameFolder, undefined, cfg.gameExe || null);
    const launchPath = cfg.launchExe || check.exePath;
    if (!launchPath) {
      return { ok: false, message: 'No game executable selected yet. ' +
        (check.errors.join(' ') || check.warnings.join(' ')) };
    }
    try {
      const child = spawn(launchPath, [], {
        cwd: check.dir || path.dirname(launchPath),
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      const st = services().session.status();
      const serverNote = st.connected
        ? ' Live 6M session: ' + st.server.name + ' (' + st.playersOnline + ' online). In-game sync arrives with the native client phase.'
        : (payload && payload.serverName ? ' Selected server: ' + payload.serverName + ' — connect from the Servers tab for a live session.' : '');
      return { ok: true, message: 'Launching ' + (cfg.gameSource === 'sbt' ? 'SBT' : 'game') + ' from ' + launchPath + '…' + serverNote };
    } catch (err) {
      return { ok: false, message: 'Failed to launch game: ' + err.message };
    }
  });

  // FiveM-style updates: status/check/apply/rollback + restart into new build.
  ipcMain.handle('update:status', () => services().updates.status());
  ipcMain.handle('update:check', () => services().updates.check());
  ipcMain.handle('update:apply', () => services().updates.apply());
  ipcMain.handle('update:rollback', () => services().updates.rollback());
  ipcMain.handle('app:restart', () => { app.relaunch(); app.quit(); return { ok: true }; });

  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', async () => {
  if (host) await host.stop().catch(() => {});
  if (process.platform !== 'darwin') app.quit();
});
