/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * Bundled SixM server core (original implementation by L3M-75).
 */
'use strict';
/**
 * Discord role gate — verifies, at connect time, that a player holds a
 * required role in the server owner's Discord guild. This is how serious
 * FiveM RP servers run their allowlist ("no Discord role, no join").
 *
 * How it works: the game server asks the Discord API, using the owner's
 * bot token, for the player's guild member object and reads its roles:
 *   GET {apiBase}/guilds/{guildId}/members/{userId}
 *   Authorization: Bot <token>          (token from env var ONLY)
 *
 * The player presents `discord:<userId>` in their handshake identifiers
 * (launcher Profile → Link Discord). That id alone proves nothing — the
 * role check is what gates — but a player could present someone else's
 * id, so production account linking should use Discord OAuth2 to prove
 * ownership (documented in docs/ALLOWLIST.md; ID entry is the interim).
 *
 * fetch + apiBase are injectable so tests mock the Discord API; no real
 * token exists in this repo or in server.cfg.
 */

const DEFAULT_API_BASE = 'https://discord.com/api/v10';

class DiscordRoleGate {
  constructor(opts = {}) {
    this.guildId = String(opts.guildId || '').trim();
    this.roleIds = (opts.roleIds || []).map(String).filter(Boolean);
    this.priorityRoleIds = (opts.priorityRoleIds || []).map(String).filter(Boolean);
    this.botToken = opts.botToken || '';
    this.apiBase = String(opts.apiBase || DEFAULT_API_BASE).replace(/\/$/, '');
    this.fetchImpl = opts.fetchImpl || globalThis.fetch;
    this.cacheTtlMs = opts.cacheTtlMs ?? 60000;
    this.timeoutMs = opts.timeoutMs ?? 4000;
    this.logger = opts.logger || console;
    this.cache = new Map(); // userId -> {at, result}
  }

  /** Gate is usable only with guild + at least one role + a bot token. */
  get configured() {
    return !!(this.guildId && this.roleIds.length);
  }

  get ready() {
    return this.configured && !!this.botToken;
  }

  /**
   * Verify a Discord user. Never throws.
   * @returns {Promise<{status:string, ok:boolean, priority:boolean,
   *   roles:string[], cached?:boolean, error?:string}>}
   *   status: ok | no-role | not-member | no-identifier |
   *           not-configured | error   (error = API unreachable/5xx/auth)
   */
  async verify(userId) {
    if (!this.configured) return { status: 'not-configured', ok: false, priority: false, roles: [] };
    if (!userId || !/^\d{5,25}$/.test(String(userId))) {
      return { status: 'no-identifier', ok: false, priority: false, roles: [] };
    }
    if (!this.botToken) {
      return { status: 'error', ok: false, priority: false, roles: [],
        error: 'Discord bot token is not set on the server (env var)' };
    }
    const id = String(userId);
    const hit = this.cache.get(id);
    if (hit && Date.now() - hit.at < this.cacheTtlMs) {
      return { ...hit.result, cached: true };
    }
    let result;
    try {
      const res = await this.fetchImpl(
        `${this.apiBase}/guilds/${this.guildId}/members/${id}`,
        {
          headers: { Authorization: 'Bot ' + this.botToken, Accept: 'application/json' },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      if (res.status === 404) {
        result = { status: 'not-member', ok: false, priority: false, roles: [] };
      } else if (!res.ok) {
        result = { status: 'error', ok: false, priority: false, roles: [],
          error: 'Discord API HTTP ' + res.status };
      } else {
        const member = await res.json();
        const roles = Array.isArray(member.roles) ? member.roles.map(String) : [];
        const ok = this.roleIds.some((r) => roles.includes(r));
        result = {
          status: ok ? 'ok' : 'no-role',
          ok,
          priority: this.priorityRoleIds.some((r) => roles.includes(r)),
          roles,
        };
      }
    } catch (err) {
      result = { status: 'error', ok: false, priority: false, roles: [],
        error: 'Discord API unreachable: ' + err.message };
    }
    // Cache definitive answers; errors retry next connect.
    if (result.status !== 'error') this.cache.set(id, { at: Date.now(), result });
    return result;
  }

  clearCache() { this.cache.clear(); }
}

module.exports = { DiscordRoleGate, DEFAULT_API_BASE };
