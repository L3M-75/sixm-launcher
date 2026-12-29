/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 */
'use strict';
/**
 * Host-a-server mode: runs the bundled SixM game server (src/server/)
 * inside the launcher so the owner can create a real server on his PC
 * today. Friends join via LAN address, or via public IP after the owner
 * forwards the TCP port on his router. Announcing to a master list is
 * optional and only happens when a master URL is configured.
 */
const os = require('node:os');
const path = require('node:path');
const { GameServer } = require('../server/gameserver');

function lanAddresses() {
  const out = [];
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const i of ifaces || []) {
      if (i.family === 'IPv4' && !i.internal) out.push(i.address);
    }
  }
  return out;
}

function validateHostOptions(opts = {}) {
  const name = String(opts.name || '').trim().slice(0, 64) || 'My SixM Server';
  const maxPlayers = Math.max(2, Math.min(256, Number(opts.maxPlayers) || 32));
  const port = opts.port === undefined || opts.port === '' ? 30120 : Number(opts.port);
  if (port < 1024 || port > 65535) return { ok: false, error: 'Port must be between 1024 and 65535.' };
  const mode = ['roleplay', 'racing', 'drift', 'freeroam'].includes(opts.mode) ? opts.mode : 'freeroam';
  return {
    ok: true,
    value: {
      name, maxPlayers, port, mode,
      allowlist: opts.allowlist === true,
      announce: opts.announce === true,
      masterUrl: typeof opts.masterUrl === 'string' ? opts.masterUrl.trim() : '',
      publicHost: typeof opts.publicHost === 'string' ? opts.publicHost.trim() : '',
    },
  };
}

class HostManager {
  constructor(opts = {}) {
    this.baseDir = opts.baseDir || process.cwd();
    this.server = null;
    this.options = null;
    this.logs = [];
    this.chat = [];
    this.startedAt = null;
  }

  log(text) {
    this.logs.push({ time: Date.now(), text: String(text) });
    if (this.logs.length > 200) this.logs.shift();
  }

  async start(opts) {
    if (this.server) return { ok: false, error: 'A server is already running. Stop it first.' };
    const v = validateHostOptions(opts);
    if (!v.ok) return v;
    const o = v.value;
    const logger = {
      log: (...a) => this.log(a.join(' ')),
      error: (...a) => this.log('ERROR ' + a.join(' ')),
      warn: (...a) => this.log(a.join(' ')),
    };
    const server = new GameServer({
      baseDir: this.baseDir,
      allowlistFile: path.join(this.baseDir, 'host-allowlist.json'),
      logger,
      config: {
        sv_hostname: o.name,
        sv_maxclients: o.maxPlayers,
        sv_port: o.port,
        sv_host: '0.0.0.0',
        sv_mode: o.mode,
        sv_allowlist: o.allowlist,
        sv_announce: o.announce && !!o.masterUrl,
        sv_masterUrl: o.masterUrl || undefined,
        sv_publicHost: o.publicHost || lanAddresses()[0] || '127.0.0.1',
        sv_tags: 'hosted-from-launcher',
      },
    });
    // Capture chat/join/leave for the host console UI.
    const origBroadcast = server.broadcast.bind(server);
    server.broadcast = (msg, exceptId) => {
      if (msg && msg.type === 'chat') {
        this.chat.push({ time: Date.now(), from: msg.from, text: msg.text });
        if (this.chat.length > 100) this.chat.shift();
      }
      if (msg && msg.type === 'playerJoined') this.log('joined: ' + msg.player.name);
      if (msg && msg.type === 'playerLeft') this.log('left: ' + msg.name);
      return origBroadcast(msg, exceptId);
    };
    try {
      await server.start();
    } catch (err) {
      return { ok: false, error: 'Could not start server: ' + err.message +
        (err.code === 'EADDRINUSE' ? ' (port ' + o.port + ' is already in use — pick another port)' : '') };
    }
    this.server = server;
    this.options = o;
    this.startedAt = Date.now();
    this.log('Server "' + o.name + '" is live on port ' + server.port);
    return { ok: true, status: this.status() };
  }

  async stop() {
    if (!this.server) return { ok: true, status: this.status() };
    const s = this.server;
    this.server = null;
    this.options = null;
    this.startedAt = null;
    try { await s.stop(); } catch { /* already down */ }
    this.log('Server stopped.');
    return { ok: true, status: this.status() };
  }

  command(line) {
    if (!this.server) return { ok: false, error: 'No server running.' };
    const out = this.server.executeConsole(String(line || ''));
    this.log('> ' + line + (out ? '\n' + out : ''));
    return { ok: true, output: out, status: this.status() };
  }

  status() {
    if (!this.server) {
      return { running: false, lan: lanAddresses(), logs: this.logs.slice(-50), chat: this.chat.slice(-50) };
    }
    const port = this.server.port;
    const lan = lanAddresses();
    return {
      running: true,
      name: this.options.name,
      mode: this.options.mode,
      allowlist: this.options.allowlist,
      port,
      maxPlayers: this.options.maxPlayers,
      players: this.server.playerList(),
      queue: this.server.queue.length,
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
      localAddress: '127.0.0.1:' + port,
      lanAddresses: lan.map((ip) => ip + ':' + port),
      directConnect: (lan[0] || '127.0.0.1') + ':' + port,
      logs: this.logs.slice(-50),
      chat: this.chat.slice(-50),
    };
  }
}

module.exports = { HostManager, validateHostOptions, lanAddresses };
