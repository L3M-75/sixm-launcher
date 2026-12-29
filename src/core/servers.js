/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, version 3. See the LICENSE file for details.
 */
'use strict';
/**
 * Server-browser logic for 6M (phase 1).
 * Ships with clearly-labeled SAMPLE entries (no fake player counts/ping)
 * so the UI can be exercised; hidden unless the user enables them.
 * real server discovery arrives with the phase-2 networking layer.
 * Users can add their own servers / direct-connect, which persist in config.
 */

const SAMPLE_SERVERS = Object.freeze([
  { id: 'sample-1', name: '[SAMPLE] 6M City RP — Downtown', host: '127.0.0.1', port: 30120, mode: 'roleplay', players: null, maxPlayers: 256, ping: null, tags: ['rp', 'economy', 'jobs'], sample: true },
  { id: 'sample-2', name: '[SAMPLE] 6M Racing League', host: '127.0.0.1', port: 30121, mode: 'racing', players: null, maxPlayers: 64, ping: null, tags: ['racing', 'time-trial'], sample: true },
  { id: 'sample-3', name: '[SAMPLE] 6M Drift Zone', host: '127.0.0.1', port: 30122, mode: 'drift', players: null, maxPlayers: 128, ping: null, tags: ['drift', 'freeroam'], sample: true },
  { id: 'sample-4', name: '[SAMPLE] 6M Freeroam Sandbox', host: '127.0.0.1', port: 30123, mode: 'freeroam', players: null, maxPlayers: 64, ping: null, tags: ['freeroam', 'stunts'], sample: true },
  { id: 'sample-5', name: '[SAMPLE] 6M Hardcore RP — Whitelist', host: '127.0.0.1', port: 30124, mode: 'roleplay', players: null, maxPlayers: 256, ping: null, tags: ['rp', 'whitelist', 'serious'], sample: true, allowlist: true },
]);

const MODES = ['all', 'favorites', 'allowlist', 'roleplay', 'racing', 'drift', 'freeroam'];

/**
 * Filter + sort a server list.
 * @param {Array} servers
 * @param {{query?:string, mode?:string, favorites?:string[], sort?:string, hideFull?:boolean, hideEmpty?:boolean}} opts
 */
function filterServers(servers, opts = {}) {
  const { query = '', mode = 'all', favorites = [], sort = 'players',
    hideFull = false, hideEmpty = false, allowlistOnly = false } = opts;
  const q = query.trim().toLowerCase();
  const favSet = new Set(favorites);

  let out = servers.filter((s) => {
    if (mode === 'favorites' && !favSet.has(s.id)) return false;
    if ((mode === 'allowlist' || allowlistOnly) && !s.allowlist) return false;
    if (mode !== 'all' && mode !== 'favorites' && mode !== 'allowlist' && s.mode !== mode) return false;
    if (hideFull && s.players != null && s.players >= s.maxPlayers) return false;
    if (hideEmpty && s.players != null && s.players <= 0) return false;
    if (q) {
      const hay = (s.name + ' ' + s.host + ' ' + (s.tags || []).join(' ')).toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const by = {
    players: (a, b) => (b.players ?? -1) - (a.players ?? -1),
    ping: (a, b) => (a.ping ?? 9999) - (b.ping ?? 9999),
    name: (a, b) => a.name.localeCompare(b.name),
  };
  out = out.slice().sort(by[sort] || by.players);
  return out;
}

function toggleFavorite(favorites, id) {
  return favorites.includes(id) ? favorites.filter((f) => f !== id) : [...favorites, id];
}

/**
 * Parse a direct-connect address "host" or "host:port".
 * @returns {{ok:boolean, host?:string, port?:number, error?:string}}
 */
function parseDirectConnect(input, defaultPort = 30120) {
  if (!input || typeof input !== 'string' || !input.trim()) {
    return { ok: false, error: 'Enter a server address, e.g. 203.0.113.10:30120' };
  }
  const raw = input.trim();
  const match = raw.match(/^([A-Za-z0-9._-]+)(?::(\d{1,5}))?$/);
  if (!match) return { ok: false, error: 'Invalid address format. Use host or host:port.' };
  const host = match[1];
  const port = match[2] ? Number(match[2]) : defaultPort;
  if (port < 1 || port > 65535) return { ok: false, error: 'Port must be between 1 and 65535.' };
  return { ok: true, host, port };
}

/** Build a persistable custom-server entry from a direct-connect address. */
function makeCustomServer(host, port, name) {
  return {
    id: 'custom-' + host + '-' + port,
    name: name && name.trim() ? name.trim() : host + ':' + port,
    host,
    port,
    mode: 'freeroam',
    players: 0,
    maxPlayers: 64,
    ping: 0,
    tags: ['custom'],
    sample: false,
  };
}

module.exports = { SAMPLE_SERVERS, MODES, filterServers, toggleFavorite, parseDirectConnect, makeCustomServer };
