/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, version 3. See the LICENSE file for details.
 */
'use strict';
/**
 * Zero-dependency dev/preview server for the 6M launcher UI.
 * Lets the exact same renderer run in a browser on Linux/macOS for
 * development and smoke tests. The shipped Windows app is Electron
 * (src/main.js); this server mirrors its IPC API over HTTP.
 *
 * Usage: node scripts/dev-server.js [port]   (default 3616)
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { validateGameFolder } = require('../src/core/gameFolder');
const { mergeConfig } = require('../src/core/config');
const { SAMPLE_SERVERS, parseDirectConnect, makeCustomServer } = require('../src/core/servers');
const { listServers, LauncherSession } = require('../src/core/session');
const { UpdateService } = require('../src/core/updateService');
const { discoverGame } = require('../src/core/discovery');
const session = new LauncherSession({ cacheDir: path.join(__dirname, '..', '.6m-dev-cache') });
const updates = new UpdateService({
  installDir: path.join(__dirname, '..', '.6m-dev-client'),
  getConfig: loadConfig,
});

const PORT = Number(process.argv[2]) || 3616;
const RENDERER = path.join(__dirname, '..', 'src', 'renderer');
const CONFIG_FILE = path.join(__dirname, '..', '.6m-dev-config.json');
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };

function loadConfig() {
  try {
    return mergeConfig(JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')));
  } catch {
    return mergeConfig(null);
  }
}

function sendJson(res, obj, status = 200) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/api/config' && req.method === 'GET') {
    return sendJson(res, loadConfig());
  }
  if (url.pathname === '/api/config' && req.method === 'POST') {
    const merged = mergeConfig(await readBody(req));
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(merged, null, 2));
    return sendJson(res, merged);
  }
  if (url.pathname === '/api/discover') {
    const cfg = loadConfig();
    const sel = discoverGame({ argv: process.argv.slice(3), saved: cfg });
    if (!sel || (cfg.setupComplete && sel.source !== 'arg' && sel.source !== 'shared')) {
      return sendJson(res, { config: cfg, discovery: null });
    }
    if (sel.gameFolder) cfg.gameFolder = sel.gameFolder;
    if (sel.gameExe) cfg.gameExe = sel.gameExe;
    if (sel.launchExe) cfg.launchExe = sel.launchExe;
    cfg.gameSource = sel.source;
    if (cfg.gameFolder || cfg.launchExe) cfg.setupComplete = true;
    const merged = mergeConfig(cfg);
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(merged, null, 2));
    return sendJson(res, { config: merged, discovery: sel });
  }
  if (url.pathname === '/api/servers') return sendJson(res, SAMPLE_SERVERS);
  if (url.pathname === '/api/server-list') return sendJson(res, await listServers(loadConfig().masterUrl));
  if (url.pathname === '/api/connect' && req.method === 'POST') {
    const payload = await readBody(req);
    try {
      return sendJson(res, await session.connect({ ...payload, playerName: loadConfig().profile.name, discordId: loadConfig().profile.discordId }));
    } catch (err) {
      return sendJson(res, { ok: false, message: err.message, rejection: err.rejection || null });
    }
  }
  if (url.pathname === '/api/disconnect' && req.method === 'POST') {
    session.disconnect(); return sendJson(res, { ok: true });
  }
  if (url.pathname === '/api/session') return sendJson(res, session.status());
  if (url.pathname === '/api/validate') {
    return sendJson(res, validateGameFolder(url.searchParams.get('path') || '', undefined, url.searchParams.get('exe') || null));
  }
  if (url.pathname === '/api/direct' && req.method === 'POST') {
    const { input } = await readBody(req);
    const parsed = parseDirectConnect(input);
    if (!parsed.ok) return sendJson(res, parsed);
    return sendJson(res, { ok: true, server: makeCustomServer(parsed.host, parsed.port) });
  }
  if (url.pathname === '/api/play' && req.method === 'POST') {
    const payload = await readBody(req);
    const cfg = loadConfig();
    const check = validateGameFolder(cfg.gameFolder, undefined, cfg.gameExe || null);
    const launchPath = cfg.launchExe || check.exePath;
    if (!launchPath) {
      return sendJson(res, { ok: false, message: 'No game executable selected yet. ' +
        (check.errors.join(' ') || check.warnings.join(' ')) });
    }
    // Dev preview never spawns the game; the Electron build does.
    const st = session.status();
    const serverNote = st.connected
      ? ' Live 6M session: ' + st.server.name + ' (' + st.playersOnline + ' online).'
      : (payload.serverName ? ' Selected server: ' + payload.serverName + '.' : '');
    return sendJson(res, {
      ok: true,
      message: '[dev preview] Would launch ' + launchPath + ' — install the Windows build to actually play.' + serverNote,
    });
  }

  if (url.pathname === '/api/update/status') return sendJson(res, updates.status());
  if (url.pathname === '/api/update/check' && req.method === 'POST') return sendJson(res, await updates.check());
  if (url.pathname === '/api/update/apply' && req.method === 'POST') return sendJson(res, await updates.apply());
  if (url.pathname === '/api/update/rollback' && req.method === 'POST') return sendJson(res, updates.rollback());
  if (url.pathname === '/api/restart' && req.method === 'POST') {
    return sendJson(res, { ok: true, message: '[dev preview] Restart the dev server to load the new version.' });
  }

  // Static renderer files
  const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const file = path.join(RENDERER, rel);
  if (!file.startsWith(RENDERER) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); return res.end('not found');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

server.listen(PORT, () => {
  console.log('6M launcher dev preview at http://localhost:' + PORT);
});
