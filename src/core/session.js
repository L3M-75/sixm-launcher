/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, version 3. See the LICENSE file for details.
 */
'use strict';
/**
 * Launcher networking (phase 2): live master server list with labeled
 * sample fallback, and a real 6M protocol session to a game server.
 * Shared by Electron main and the browser dev preview.
 * In-game entity sync needs the native client component (next phase);
 * this session is the real connection/handshake/chat/state channel.
 */
const { SixMClient, fetchServerList } = require('./netClient');
const { SAMPLE_SERVERS } = require('./servers');

async function listServers(masterUrl) {
  if (!masterUrl) return { source: 'none', servers: [] };
  try {
    const servers = await fetchServerList(masterUrl);
    return { source: 'master', servers: servers.map(normalize) };
  } catch (err) {
    return { source: 'offline', error: err.message, servers: [] };
  }
}

function normalize(s) {
  return {
    id: s.id, name: s.name, host: s.host, port: s.port,
    mode: s.mode || 'freeroam', players: s.players || 0,
    maxPlayers: s.maxPlayers || 64, ping: s.ping || 0,
    tags: s.tags || [], sample: false,
    allowlist: s.allowlist === true,
    queue: s.queue || 0,
  };
}

class LauncherSession {
  constructor(opts = {}) {
    this.cacheDir = opts.cacheDir || null; // resource content cache (FiveM-style)
    this.client = null;
    this.server = null;
    this.connecting = null; // {name, stage, message, position, queueSize, discordInvite}
    this.lastRejection = null; // {reason, code, discordInvite}
    this.events = []; // recent session events for UI status
  }

  log(text) {
    this.events.push({ time: Date.now(), text });
    if (this.events.length > 50) this.events.shift();
  }

  async connect({ host, port, name, playerName, discordId }) {
    this.disconnect();
    this.lastRejection = null;
    this.connecting = { name: name || host + ':' + port, stage: 'connecting',
      message: 'Connecting…', position: null, queueSize: null, discordInvite: null };
    const identifiers = ['launcher:' + (playerName || 'Player')];
    if (discordId && /^\d{5,25}$/.test(String(discordId))) {
      identifiers.push('discord:' + String(discordId));
    }
    const client = new SixMClient({
      name: playerName || 'Player',
      identifiers,
      cacheDir: this.cacheDir,
      logger: { log: (t) => this.log(t.replace(/^\[cache\] /, 'Content cache: ')), error: (t) => this.log(t) },
    });
    this.client = client; // visible to status()/disconnect() while queued
    client.on('deferral', (d) => {
      this.connecting = { name: name || host + ':' + port, stage: d.stage,
        message: d.message, position: d.position ?? null,
        queueSize: d.queueSize ?? null, discordInvite: d.discordInvite || null };
      this.log(d.message);
    });
    client.on('reject', (reason, details) => {
      this.lastRejection = { reason, code: (details && details.code) || null,
        discordInvite: (details && details.discordInvite) || null };
      this.log('Rejected: ' + reason);
    });
    client.on('chat', (m) => this.log(`${m.from}: ${m.text}`));
    client.on('playerJoined', (p) => this.log(`${p.name} joined`));
    client.on('playerLeft', (m) => this.log(`${m.name} left`));
    client.on('kick', (r) => this.log('Kicked: ' + r));
    client.on('close', () => this.log('Disconnected from server'));
    let welcome;
    try {
      welcome = await client.connect(host, port);
    } catch (err) {
      this.connecting = null;
      if (this.client === client) this.client = null;
      err.rejection = this.lastRejection;
      throw err;
    }
    this.connecting = null;
    const cache = await client.waitForResourceSync();
    client.executeClientScripts();
    this.server = { host, port, name: name || welcome.server.name };
    this.log(`Connected to ${welcome.server.name} as player #${welcome.playerId} (${welcome.players.length} online)`);
    return {
      ok: true,
      message: `Connected to ${welcome.server.name} — player #${welcome.playerId}, ${welcome.players.length} online. ` +
        (cache ? `Content cache: ${cache.cached.length} hit(s), ${cache.downloaded.length} downloaded. ` : '') +
        'Session is live (chat/state channel); in-game sync arrives with the native client phase.',
      cache,
      playerId: welcome.playerId,
      players: welcome.players.length,
      server: welcome.server,
    };
  }

  disconnect() {
    if (this.client) this.client.disconnect(); // cancels queue wait too
    this.client = null;
    this.server = null;
    this.connecting = null;
  }

  status() {
    return {
      connected: !!(this.client && this.client.connected),
      connecting: this.connecting,
      rejection: this.lastRejection,
      server: this.server,
      playerId: this.client ? this.client.playerId : null,
      playersOnline: this.client ? this.client.players.size : 0,
      latency: this.client ? this.client.latency : null,
      events: this.events.slice(-10),
    };
  }
}

module.exports = { listServers, LauncherSession };
