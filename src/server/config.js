/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * Bundled SixM server core (original implementation by L3M-75).
 */
'use strict';
/**
 * server.cfg parser — FiveM-style convars, original implementation.
 *
 *   # comment
 *   sv_hostname "My 6M Server"
 *   sv_maxclients 64
 *   endpoint_add_tcp "0.0.0.0:30120"
 *   set sv_masterUrl "http://127.0.0.1:30110"
 *   ensure welcome
 *   ensure chat-commands
 */

function parseValue(raw) {
  const v = raw.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1);
  }
  if (/^-?\d+$/.test(v)) return Number(v);
  if (/^-?\d+\.\d+$/.test(v)) return Number(v);
  if (v === 'true') return true;
  if (v === 'false') return false;
  return v;
}

function parseServerCfg(text) {
  const values = {};
  const ensure = [];
  const raw = [];
  for (const lineRaw of String(text).split(/\r?\n/)) {
    const line = lineRaw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const m = line.match(/^(\S+)\s*(.*)$/);
    if (!m) continue;
    const key = m[1];
    const rest = m[2] || '';
    if (key === 'ensure' || key === 'start') {
      const name = rest.trim().split(/\s+/)[0];
      if (name && !ensure.includes(name)) ensure.push(name);
    } else if (key === 'set' || key === 'sets' || key === 'setr') {
      const m2 = rest.match(/^(\S+)\s*(.*)$/);
      if (m2) values[m2[1]] = parseValue(m2[2] || '');
    } else if (/^[A-Za-z0-9_.-]+$/.test(key) && rest) {
      values[key] = parseValue(rest);
    } else {
      raw.push(line); // e.g. add_ace lines — kept for future ACL support
    }
  }
  return { values, ensure, raw };
}

const DEFAULTS = Object.freeze({
  sv_hostname: '6M Server',
  sv_maxclients: 64,
  sv_port: 30120,
  sv_host: '0.0.0.0',
  sv_publicHost: '127.0.0.1',
  sv_mode: 'freeroam',
  sv_map: 'los-santos',
  sv_tags: '',
  sv_tickrate: 20,
  sv_masterUrl: 'http://127.0.0.1:30110',
  sv_announce: true,
  sv_licenseKey: '',
  sv_endpointPrivacy: false,
  // Allowlist + Discord role gate (docs/ALLOWLIST.md)
  sv_allowlist: false,          // 1 = only allowlisted / Discord-role players join
  sv_allowlistMessage: '',      // rejection text shown to non-allowlisted players
  sv_allowlistFile: 'allowlist.json', // persistent entries, next to server.cfg
  sv_discordInvite: '',         // shown on rejection, e.g. https://discord.gg/yourserver
  sv_discordGuildId: '',        // Discord server (guild) id
  sv_discordRoleId: '',         // required role id(s), comma-separated = any of them
  sv_discordRequireRole: false, // 1 = Discord role mandatory even if manually listed
  sv_discordFailMode: 'closed', // closed = reject when Discord API is down; open = let linked players in
  sv_discordBotTokenEnv: 'SIXM_DISCORD_BOT_TOKEN', // env var holding the bot token (never in cfg)
  // Join queue (allowlist servers): full server queues instead of rejecting
  sv_queue: true,
  sv_queueMax: 100,
  sv_priorityIdentifiers: '',   // comma-separated identifiers that jump the queue
  sv_priorityRoleId: '',        // Discord role id(s) that jump the queue
});

function withDefaults(values) {
  const out = { ...DEFAULTS, ...(values || {}) };
  // endpoint_add_tcp "0.0.0.0:30120" overrides host/port, FiveM-style.
  const ep = values && (values.endpoint_add_tcp || values.endpoint);
  if (typeof ep === 'string') {
    const m = ep.match(/^(.+):(\d+)$/);
    if (m) { out.sv_host = m[1]; out.sv_port = Number(m[2]); }
  }
  out.sv_maxclients = Math.max(1, Math.min(1024, Number(out.sv_maxclients) || 64));
  out.sv_tickrate = Math.max(1, Math.min(60, Number(out.sv_tickrate) || 20));
  out.sv_port = Number.isFinite(Number(out.sv_port)) ? Number(out.sv_port) : 30120; // 0 = ephemeral (tests)
  out.tags = String(out.sv_tags || '').split(',').map((t) => t.trim()).filter(Boolean);
  const bool = (v) => v === true || v === 1 || v === '1' || v === 'true';
  const list = (v) => (Array.isArray(v) ? v : String(v || '').split(','))
    .map((s) => String(s).trim()).filter(Boolean);
  out.sv_allowlist = bool(out.sv_allowlist);
  out.sv_discordRequireRole = bool(out.sv_discordRequireRole);
  out.sv_queue = bool(out.sv_queue);
  out.sv_queueMax = Math.max(0, Math.min(10000, Number(out.sv_queueMax) || 0));
  out.sv_discordFailMode = String(out.sv_discordFailMode).toLowerCase() === 'open' ? 'open' : 'closed';
  out.discordRoleIds = list(out.sv_discordRoleId);
  out.priorityRoleIds = list(out.sv_priorityRoleId);
  out.priorityIdentifiers = list(out.sv_priorityIdentifiers);
  return out;
}

module.exports = { parseServerCfg, withDefaults, DEFAULTS };
