/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * Bundled SixM server core (original implementation by L3M-75).
 */
'use strict';
/**
 * 6M game server (FXServer-like role, original implementation).
 *
 * Server-authoritative basics: handshake + protocol check, full/ban
 * rejection, state sanity checks + rate limits, chat rate limit, tick
 * snapshots with interpolation-friendly state (pos/rot/vel/health),
 * entity spawn/despawn, ping measurement, master heartbeat, console
 * commands, and the resource system (src/resources.js).
 */
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PROTOCOL_VERSION, encode, createLineParser } = require('./protocol');
const { withDefaults } = require('./config');
const { ResourceManager } = require('./resources');
const { AllowlistStore, normalizeIdentifier, discordIdFrom } = require('./allowlist');
const { DiscordRoleGate } = require('./discord');

const SPAWN = [0, 0, 72]; // placeholder spawn until native client/map phase
const MAX_SPEED = 150;    // m/s sanity ceiling (jets etc.); faster = dropped update
const MAX_COORD = 20000;

function isVec3(v) {
  return Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n) && Math.abs(n) <= MAX_COORD);
}

class GameServer {
  constructor(opts = {}) {
    this.cfg = withDefaults(opts.config || {});
    this.ensureList = opts.ensure || [];
    this.resourcesDir = opts.resourcesDir;
    this.logger = opts.logger || console;
    this.bans = new Set(opts.bans || []); // identifiers or names
    this.onQuit = opts.onQuit || null;
    this.id = opts.id || crypto.randomUUID();
    this.players = new Map();
    this.queue = []; // pending connections waiting for a slot (allowlist servers)
    this.entities = new Map();
    // Allowlist + Discord role gate (docs/ALLOWLIST.md). Bot token comes
    // from the environment only — never from server.cfg or committed files.
    const allowlistFile = opts.allowlistFile !== undefined ? opts.allowlistFile
      : path.join(opts.baseDir || process.cwd(), this.cfg.sv_allowlistFile);
    this.allowlist = opts.allowlist instanceof AllowlistStore
      ? opts.allowlist
      : new AllowlistStore(allowlistFile, opts.allowlistEntries || []);
    this.discord = opts.discordGate || new DiscordRoleGate({
      guildId: this.cfg.sv_discordGuildId,
      roleIds: this.cfg.discordRoleIds,
      priorityRoleIds: this.cfg.priorityRoleIds,
      botToken: opts.discordBotToken ??
        process.env[this.cfg.sv_discordBotTokenEnv || 'SIXM_DISCORD_BOT_TOKEN'] ?? '',
      fetchImpl: opts.discordFetch,
      apiBase: opts.discordApiBase,
      logger: this.logger,
    });
    this.nextPlayerId = 1;
    this.nextEntityId = 1;
    this.tick = 0;
    this.startedAt = null;
    this.resources = this.resourcesDir
      ? new ResourceManager(this, this.resourcesDir, this.logger)
      : null;
    this.net = net.createServer((socket) => this.onConnection(socket));
  }

  get name() { return this.cfg.sv_hostname; }
  get port() { return this.net.address() ? this.net.address().port : this.cfg.sv_port; }
  /** Allowlist gate active via sv_allowlist or a configured Discord role. */
  get gateEnabled() { return !!(this.cfg.sv_allowlist || this.discord.configured); }
  /** Full gated servers queue allowlisted players instead of rejecting. */
  get queueEnabled() { return this.gateEnabled && this.cfg.sv_queue && this.cfg.sv_queueMax > 0; }

  async start() {
    if (this.resources) {
      for (const r of this.resources.ensureAll(this.ensureList)) {
        if (!r.ok) this.logger.error(`[server] ensure ${r.name}: ${r.error}`);
      }
    }
    await new Promise((resolve, reject) => {
      this.net.once('error', reject);
      this.net.listen(this.cfg.sv_port, this.cfg.sv_host, resolve);
    });
    this.startedAt = Date.now();
    const tickMs = Math.round(1000 / this.cfg.sv_tickrate);
    this.tickTimer = setInterval(() => this.onTick(), tickMs);
    this.pingTimer = setInterval(() => this.pingAll(), 5000);
    if (this.cfg.sv_announce && this.cfg.sv_masterUrl) {
      this.heartbeat();
      this.heartbeatTimer = setInterval(() => this.heartbeat(), 15000);
    }
    this.logger.log(`[server] "${this.name}" listening on ${this.cfg.sv_host}:${this.port} ` +
      `(max ${this.cfg.sv_maxclients}, tick ${this.cfg.sv_tickrate}Hz, protocol v${PROTOCOL_VERSION})`);
    if (!this.cfg.sv_licenseKey) {
      this.logger.log('[server] sv_licenseKey is empty — placeholder only in this phase; set one in server.cfg before going public.');
    }
    if (this.gateEnabled) {
      this.logger.log(`[server] allowlist ON (${this.allowlist.size} manual entr${this.allowlist.size === 1 ? 'y' : 'ies'}` +
        (this.discord.configured
          ? `, Discord role gate guild ${this.discord.guildId} role(s) ${this.discord.roleIds.join(',')}` +
            (this.discord.ready ? '' : ' — WARNING: bot token env var is not set, Discord checks will fail')
          : '') + ')');
    }
    return this.port;
  }

  async stop() {
    clearInterval(this.tickTimer);
    clearInterval(this.pingTimer);
    clearInterval(this.heartbeatTimer);
    if (this.cfg.sv_announce && this.cfg.sv_masterUrl) {
      await this.masterPost('/goodbye', { id: this.id }).catch(() => {});
    }
    for (const p of this.players.values()) p.socket.destroy();
    this.players.clear();
    for (const q of this.queue) q.conn.socket.destroy();
    this.queue = [];
    if (this.resources) this.resources.stopAll();
    await new Promise((resolve) => this.net.close(resolve));
  }

  /* ---------------- master announce ---------------- */
  heartbeat() {
    return this.masterPost('/heartbeat', {
      id: this.id,
      name: this.name,
      host: this.cfg.sv_publicHost,
      port: this.port,
      players: this.players.size,
      maxPlayers: this.cfg.sv_maxclients,
      mode: this.cfg.sv_mode,
      map: this.cfg.sv_map,
      tags: this.cfg.tags,
      allowlist: this.gateEnabled,
      queue: this.queue.length,
      version: '6m-platform/0.2.0',
    }).catch((err) => this.logger.log(`[server] master heartbeat failed (${err.message}) — server still playable via direct connect`));
  }

  async masterPost(pathname, body) {
    const res = await fetch(this.cfg.sv_masterUrl.replace(/\/$/, '') + pathname, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error('master HTTP ' + res.status);
    return res.json();
  }

  /* ---------------- players ---------------- */
  publicPlayer(p) {
    if (!p) return null;
    return {
      id: p.id, name: p.name, ping: p.ping,
      pos: p.state.pos, rot: p.state.rot, vel: p.state.vel, health: p.state.health,
    };
  }

  playerList() {
    return [...this.players.values()].map((p) => this.publicPlayer(p));
  }

  onConnection(socket) {
    socket.setNoDelay(true);
    // Connection lifecycle: hello → gate checks (deferrals) → queue? → player.
    const conn = { socket, player: null, queued: null, helloSeen: false, closed: false };
    const helloTimer = setTimeout(() => { if (!conn.helloSeen) socket.destroy(); }, 5000);
    const push = createLineParser((msg) => {
      if (!conn.helloSeen) {
        conn.helloSeen = true;
        clearTimeout(helloTimer);
        this.handleHello(conn, msg).catch((err) =>
          this.logger.error('[server] hello failed: ' + err.message));
        return;
      }
      if (conn.player) this.handleMessage(conn.player, msg);
      // Messages while queued/checking are ignored (ping answered by client timeout logic).
    }, () => { /* malformed input ignored; repeated abuse just never joins */ });
    socket.on('data', push);
    socket.on('error', () => {});
    socket.on('close', () => {
      clearTimeout(helloTimer);
      conn.closed = true;
      if (conn.queued) this.dequeue(conn.queued, 'disconnected while queued');
      if (conn.player && this.players.has(conn.player.id)) {
        this.removePlayer(conn.player, 'disconnected');
      }
    });
  }

  reject(socket, reason, extra = {}) {
    try {
      socket.write(encode({
        type: 'reject', reason,
        discordInvite: this.cfg.sv_discordInvite || undefined,
        ...extra,
      }));
    } catch { /* closed */ }
    socket.end();
    return null;
  }

  /** FiveM-style connecting-screen update while checks/queue run. */
  defer(conn, stage, message, extra = {}) {
    try {
      conn.socket.write(encode({
        type: 'deferral', stage, message,
        discordInvite: this.cfg.sv_discordInvite || undefined,
        ...extra,
      }));
    } catch { /* closed */ }
  }

  /**
   * Allowlist + Discord-role gate. Manual allowlist entry OR required
   * Discord role grants access (sv_discordRequireRole makes the role
   * mandatory). Discord API failure follows sv_discordFailMode.
   * @returns {Promise<{allowed:boolean, priority:boolean, code?:string, reason?:string}>}
   */
  async checkGate(name, identifiers) {
    const listed = this.allowlist.check(identifiers, name);
    const priorityById = identifiers.some((i) =>
      this.cfg.priorityIdentifiers.map(normalizeIdentifier).includes(normalizeIdentifier(i)));
    if (!this.gateEnabled) return { allowed: true, priority: priorityById };

    let discord = null;
    if (this.discord.configured) {
      const discordId = discordIdFrom(identifiers);
      if (discordId) discord = await this.discord.verify(discordId);
    }
    const priority = priorityById || !!(discord && discord.priority);

    if (discord && discord.ok) return { allowed: true, priority, via: 'discord-role' };
    if (listed && !this.cfg.sv_discordRequireRole) {
      return { allowed: true, priority, via: 'allowlist' };
    }
    if (discord && discord.status === 'error') {
      this.logger.error(`[allowlist] Discord check failed for ${name}: ${discord.error}`);
      if (this.cfg.sv_discordFailMode === 'open' && !this.cfg.sv_discordRequireRole) {
        return { allowed: true, priority, via: 'discord-fail-open' };
      }
      if (listed) return { allowed: true, priority, via: 'allowlist' };
      return { allowed: false, priority, code: 'discord',
        reason: 'Could not verify your Discord role right now — please try again in a minute.' };
    }
    const invite = this.cfg.sv_discordInvite
      ? ` Apply in our Discord: ${this.cfg.sv_discordInvite}` : '';
    const custom = String(this.cfg.sv_allowlistMessage || '').trim();
    if (this.discord.configured && !discordIdFrom(identifiers)) {
      return { allowed: false, priority, code: 'allowlist',
        reason: (custom || 'This server is allowlisted. Link your Discord account in the launcher ' +
          '(Profile → Link Discord) and make sure you have the required role.') + invite };
    }
    if (discord && (discord.status === 'no-role' || discord.status === 'not-member')) {
      return { allowed: false, priority, code: 'allowlist',
        reason: (custom || 'This server is allowlisted and you do not have the required Discord role yet.') + invite };
    }
    return { allowed: false, priority, code: 'allowlist',
      reason: (custom || 'This server is allowlisted — you are not on the allowlist yet.') + invite };
  }

  async handleHello(conn, msg) {
    const { socket } = conn;
    if (msg.type !== 'hello') return this.reject(socket, 'expected hello handshake');
    if (msg.protocol !== PROTOCOL_VERSION) {
      return this.reject(socket,
        `protocol mismatch: server speaks v${PROTOCOL_VERSION}, client sent v${msg.protocol}`,
        { code: 'protocol' });
    }
    const name = String(msg.name || '').trim().slice(0, 32);
    if (!name) return this.reject(socket, 'a player name is required');
    const identifiers = Array.isArray(msg.identifiers)
      ? msg.identifiers.map(String).slice(0, 8) : [];
    if (this.bans.has(name) || identifiers.some((i) => this.bans.has(i))) {
      return this.reject(socket, 'you are banned from this server', { code: 'banned' });
    }
    let priority = false;
    if (this.gateEnabled) {
      this.defer(conn, 'checking', 'Checking allowlist…');
      const gate = await this.checkGate(name, identifiers);
      if (conn.closed) return null;
      if (!gate.allowed) {
        this.logger.log(`[allowlist] rejected ${name}: ${gate.reason}`);
        return this.reject(socket, gate.reason, { code: gate.code || 'allowlist' });
      }
      priority = gate.priority;
    }
    if (this.players.size >= this.cfg.sv_maxclients) {
      if (this.queueEnabled && this.queue.length < this.cfg.sv_queueMax) {
        return this.enqueue(conn, msg, name, identifiers, priority);
      }
      return this.reject(socket,
        `server is full (${this.cfg.sv_maxclients} players)` +
        (this.queueEnabled ? ' and the queue is full too' : ''), { code: 'full' });
    }
    return this.admit(conn, msg, name, identifiers);
  }

  /* ---------------- join queue ---------------- */
  enqueue(conn, msg, name, identifiers, priority) {
    const entry = { conn, msg, name, identifiers, priority: !!priority, since: Date.now() };
    conn.queued = entry;
    // Priority entries go ahead of non-priority, FIFO within each class.
    const idx = priority
      ? this.queue.findIndex((q) => !q.priority)
      : this.queue.length;
    this.queue.splice(idx === -1 ? this.queue.length : idx, 0, entry);
    this.logger.log(`[queue] ${name} queued at position ${this.queue.indexOf(entry) + 1}` +
      `${priority ? ' (priority)' : ''} (${this.queue.length} waiting)`);
    this.broadcastQueuePositions();
    this.heartbeatSoon();
    return null;
  }

  dequeue(entry, reason) {
    const idx = this.queue.indexOf(entry);
    if (idx === -1) return;
    this.queue.splice(idx, 1);
    if (entry.conn.queued === entry) entry.conn.queued = null;
    this.logger.log(`[queue] ${entry.name} left the queue (${reason})`);
    this.broadcastQueuePositions();
    this.heartbeatSoon();
  }

  broadcastQueuePositions() {
    this.queue.forEach((entry, i) => {
      this.defer(entry.conn, 'queue',
        `Server is full — you are #${i + 1} in the queue. Please wait…`,
        { position: i + 1, queueSize: this.queue.length, priority: entry.priority });
    });
  }

  /** Admit queued players while slots are free (called when a slot opens). */
  admitFromQueue() {
    while (this.queue.length && this.players.size < this.cfg.sv_maxclients) {
      const entry = this.queue[0];
      this.queue.shift();
      entry.conn.queued = null;
      if (entry.conn.closed || entry.conn.socket.destroyed) continue;
      if (this.bans.has(entry.name) || entry.identifiers.some((i) => this.bans.has(i))) {
        this.reject(entry.conn.socket, 'you are banned from this server', { code: 'banned' });
        continue;
      }
      this.logger.log(`[queue] ${entry.name} admitted from queue`);
      this.admit(entry.conn, entry.msg, entry.name, entry.identifiers);
    }
    this.broadcastQueuePositions();
  }

  admit(conn, msg, name, identifiers) {
    const { socket } = conn;
    const player = {
      id: this.nextPlayerId++,
      name, identifiers, socket,
      state: { pos: [...SPAWN], rot: [0, 0, 0], vel: [0, 0, 0], health: 200 },
      ping: 0, joinedAt: Date.now(), lastStateAt: 0, teleportGraceUntil: 0,
      stateWindow: [], chatWindow: [], violations: 0, data: {},
    };
    this.players.set(player.id, player);
    conn.player = player;
    // Content cache (FiveM-style): clients that send their cached resource
    // hashes in hello get a content manifest + only the files that changed;
    // legacy clients still receive client scripts inline in welcome.
    const cacheAware = msg.resourceCache && typeof msg.resourceCache === 'object';
    const resourceContent = this.resources ? this.resources.clientContent() : [];
    this.send(player, {
      type: 'welcome',
      playerId: player.id,
      server: {
        name: this.name, maxPlayers: this.cfg.sv_maxclients,
        mode: this.cfg.sv_mode, map: this.cfg.sv_map,
        tickRate: this.cfg.sv_tickrate, protocol: PROTOCOL_VERSION,
        allowlist: this.gateEnabled,
        discordInvite: this.cfg.sv_discordInvite || undefined,
      },
      players: this.playerList(),
      entities: [...this.entities.values()],
      clientScripts: cacheAware ? [] : (this.resources ? this.resources.clientScripts() : []),
      resourceContent,
      resources: this.resources ? this.resources.list().filter((r) => r.state === 'started').map((r) => r.name) : [],
    });
    if (cacheAware) this.syncResourceCache(player, resourceContent, msg.resourceCache);
    this.broadcast({ type: 'playerJoined', player: this.publicPlayer(player) }, player.id);
    this.logger.log(`[server] ${name} joined (id ${player.id}, ${this.players.size}/${this.cfg.sv_maxclients})`);
    if (this.resources) this.resources.emit('playerJoined', this.publicPlayer(player));
    this.heartbeatSoon();
    return player;
  }

  /**
   * Send only resource files whose hash differs from the client's cache,
   * chunked (base64) to stay under the protocol line limit, then a
   * resourceSync summary. Cache hits are logged server-side.
   */
  syncResourceCache(player, resourceContent, clientCache) {
    const downloaded = []; const cached = []; let bytes = 0;
    const CHUNK = 24 * 1024;
    for (const entry of resourceContent) {
      const have = (clientCache && clientCache[entry.resource]) || {};
      for (const f of entry.files) {
        if (have[f.path] === f.sha256) { cached.push({ resource: entry.resource, path: f.path }); continue; }
        const buf = this.resources.readClientFile(entry.resource, f.path);
        if (!buf) continue;
        const chunks = Math.max(1, Math.ceil(buf.length / CHUNK));
        for (let i = 0; i < chunks; i++) {
          this.send(player, {
            type: 'resourceFile', resource: entry.resource, path: f.path,
            sha256: f.sha256, chunk: i, chunks,
            data: buf.subarray(i * CHUNK, (i + 1) * CHUNK).toString('base64'),
          });
        }
        downloaded.push({ resource: entry.resource, path: f.path, bytes: buf.length });
        bytes += buf.length;
      }
    }
    this.send(player, { type: 'resourceSync', downloaded, cached, bytes });
    this.logger.log(`[cache] ${player.name}: ${cached.length} cache hit(s), ` +
      `${downloaded.length} file(s) downloaded (${bytes} bytes)`);
    return { downloaded, cached, bytes };
  }

  removePlayer(player, reason) {
    this.players.delete(player.id);
    this.broadcast({ type: 'playerLeft', playerId: player.id, name: player.name, reason });
    this.logger.log(`[server] ${player.name} left (${reason})`);
    if (this.resources) this.resources.emit('playerLeft', this.publicPlayer(player), reason);
    this.admitFromQueue(); // a slot just opened
    this.heartbeatSoon();
  }

  heartbeatSoon() {
    if (this.cfg.sv_announce && this.cfg.sv_masterUrl) this.heartbeat();
  }

  kick(id, reason = 'kicked by admin') {
    const p = this.players.get(Number(id));
    if (!p) return false;
    this.send(p, { type: 'kick', reason });
    p.socket.end();
    if (this.players.has(p.id)) this.removePlayer(p, 'kicked: ' + reason);
    return true;
  }

  ban(id, reason = 'banned by admin') {
    const p = this.players.get(Number(id));
    if (!p) return false;
    this.bans.add(p.name);
    for (const i of p.identifiers) this.bans.add(i);
    return this.kick(id, reason);
  }

  teleport(id, pos) {
    const p = this.players.get(Number(id));
    if (!p || !isVec3(pos)) return false;
    p.state.pos = [...pos];
    p.teleportGraceUntil = Date.now() + 2000;
    this.send(p, { type: 'teleport', pos: p.state.pos });
    return true;
  }

  /* ---------------- entities ---------------- */
  spawnEntity(type, pos, data = {}) {
    const entity = { id: this.nextEntityId++, type: String(type), pos: isVec3(pos) ? [...pos] : [...SPAWN], data };
    this.entities.set(entity.id, entity);
    this.broadcast({ type: 'entitySpawn', entity });
    return entity.id;
  }

  despawnEntity(id) {
    if (!this.entities.delete(Number(id))) return false;
    this.broadcast({ type: 'entityDespawn', entityId: Number(id) });
    return true;
  }

  /* ---------------- messaging ---------------- */
  send(player, msg) {
    try { player.socket.write(encode(msg)); } catch { /* closing */ }
  }

  broadcast(msg, exceptId = null) {
    const line = encode(msg);
    for (const p of this.players.values()) {
      if (p.id === exceptId) continue;
      try { p.socket.write(line); } catch { /* closing */ }
    }
  }

  sendChat(playerId, text) {
    const msg = { type: 'chat', from: '6M', fromId: 0, text: String(text), time: Date.now() };
    if (playerId == null) { this.broadcast(msg); return; }
    const p = this.players.get(Number(playerId));
    if (p) this.send(p, msg);
  }

  triggerClientEvent(playerId, event, data) {
    const msg = { type: 'resourceEvent', event: String(event), data: data ?? null };
    if (playerId == null) { this.broadcast(msg); return; }
    const p = this.players.get(Number(playerId));
    if (p) this.send(p, msg);
  }

  handleMessage(player, msg) {
    switch (msg.type) {
      case 'state': return this.handleState(player, msg);
      case 'chat': return this.handleChat(player, String(msg.text || ''));
      case 'command': return this.dispatchCommand(player, String(msg.name || ''), Array.isArray(msg.args) ? msg.args.map(String) : []);
      case 'ping': return this.send(player, { type: 'pong', t: msg.t, serverTime: Date.now() });
      case 'pong': {
        const t = Number(msg.t);
        if (Number.isFinite(t)) player.ping = Math.max(0, Date.now() - t);
        return undefined;
      }
      default: return undefined;
    }
  }

  handleState(player, msg) {
    const now = Date.now();
    player.stateWindow = player.stateWindow.filter((t) => now - t < 1000);
    if (player.stateWindow.length >= 90) return; // rate limit: drop excess
    player.stateWindow.push(now);
    if (!isVec3(msg.pos)) return;
    const dt = player.lastStateAt ? (now - player.lastStateAt) / 1000 : 0;
    if (dt > 0.01 && now > player.teleportGraceUntil) {
      const d = Math.hypot(
        msg.pos[0] - player.state.pos[0],
        msg.pos[1] - player.state.pos[1],
        msg.pos[2] - player.state.pos[2]);
      if (d / dt > MAX_SPEED) {
        player.violations += 1;
        if (player.violations >= 20) this.kick(player.id, 'state validation failed repeatedly');
        return; // dropped: server keeps last good state
      }
    }
    player.state.pos = [...msg.pos];
    if (isVec3(msg.rot)) player.state.rot = [...msg.rot];
    if (isVec3(msg.vel)) player.state.vel = [...msg.vel];
    if (Number.isFinite(msg.health)) {
      player.state.health = Math.max(0, Math.min(200, msg.health));
    }
    player.lastStateAt = now;
  }

  handleChat(player, text) {
    const clean = text.trim().slice(0, 256);
    if (!clean) return;
    const now = Date.now();
    player.chatWindow = player.chatWindow.filter((t) => now - t < 5000);
    if (player.chatWindow.length >= 10) {
      this.sendChat(player.id, 'Slow down — chat rate limit.');
      return;
    }
    player.chatWindow.push(now);
    if (clean.startsWith('/')) {
      const [name, ...args] = clean.slice(1).split(/\s+/);
      return this.dispatchCommand(player, name, args);
    }
    if (this.resources && this.resources.emit('chatMessage', this.publicPlayer(player), clean) === false) return;
    this.broadcast({ type: 'chat', from: player.name, fromId: player.id, text: clean, time: now });
  }

  dispatchCommand(player, name, args) {
    if (!this.resources) return;
    const res = this.resources.runCommand(name, this.publicPlayer(player), args);
    if (!res.ok) this.sendChat(player.id, res.error);
  }

  onTick() {
    this.tick += 1;
    if (this.resources) this.resources.emit('serverTick', this.tick);
    if (!this.players.size) return;
    this.broadcast({
      type: 'snapshot', tick: this.tick, time: Date.now(),
      players: this.playerList(),
      entities: [...this.entities.values()],
    });
  }

  pingAll() {
    this.broadcast({ type: 'ping', t: Date.now() });
  }

  /* ---------------- console ---------------- */
  executeConsole(line) {
    const [cmd, ...rest] = String(line).trim().split(/\s+/);
    const arg = rest.join(' ');
    switch ((cmd || '').toLowerCase()) {
      case '': return '';
      case 'help':
        return 'commands: status | players | queue | say <text> | kick <id> [reason] | ban <id> | ' +
          'allowlist add|remove|list|check <identifier> [name] | ' +
          'resources | ensure <resource> | stop <resource> | restart <resource> | quit';
      case 'status':
        return `"${this.name}" ${this.cfg.sv_host}:${this.port} players ${this.players.size}/${this.cfg.sv_maxclients} ` +
          `queue ${this.queue.length} allowlist ${this.gateEnabled ? 'on' : 'off'} ` +
          `mode ${this.cfg.sv_mode} tick ${this.cfg.sv_tickrate}Hz uptime ${Math.round((Date.now() - (this.startedAt || Date.now())) / 1000)}s`;
      case 'queue':
        return this.queue.map((q, i) =>
          `#${i + 1} ${q.name}${q.priority ? ' (priority)' : ''} waiting ${Math.round((Date.now() - q.since) / 1000)}s`
        ).join('\n') || '(queue empty)';
      case 'allowlist': case 'whitelist': {
        const [sub, target, ...nameParts] = rest;
        switch ((sub || 'list').toLowerCase()) {
          case 'add': {
            if (!target) return 'usage: allowlist add <identifier> [display name]  e.g. allowlist add discord:123456789 Ahmed';
            const entry = this.allowlist.add(target, nameParts.join(' '));
            return `allowlisted ${entry.identifier}${entry.name ? ' (' + entry.name + ')' : ''} — ${this.allowlist.size} entr${this.allowlist.size === 1 ? 'y' : 'ies'} total`;
          }
          case 'remove': case 'del': case 'delete':
            if (!target) return 'usage: allowlist remove <identifier>';
            return this.allowlist.remove(target)
              ? `removed ${normalizeIdentifier(target)} from the allowlist`
              : `${normalizeIdentifier(target)} was not on the allowlist`;
          case 'check': {
            if (!target) return 'usage: allowlist check <identifier-or-name>';
            const hit = this.allowlist.check([target], target);
            return hit ? `yes — ${hit.identifier}${hit.name ? ' (' + hit.name + ')' : ''} is allowlisted`
              : `no — ${normalizeIdentifier(target)} is not allowlisted` +
                (this.discord.configured ? ' (may still join via Discord role)' : '');
          }
          case 'list': default:
            return this.allowlist.list().map((e) =>
              `${e.identifier}${e.name ? '  ' + e.name : ''}${e.note ? '  — ' + e.note : ''}`
            ).join('\n') || '(allowlist empty — add with: allowlist add discord:<id> <name>)';
        }
      }
      case 'players':
        return this.playerList().map((p) => `#${p.id} ${p.name} ping ${p.ping}ms pos [${p.pos.map((n) => Math.round(n)).join(', ')}]`).join('\n') || '(no players)';
      case 'say':
        this.sendChat(null, arg);
        return 'sent';
      case 'kick': {
        const [id, ...reason] = rest;
        return this.kick(id, reason.join(' ') || 'kicked by admin') ? 'kicked' : 'no such player';
      }
      case 'ban': return this.ban(rest[0]) ? 'banned' : 'no such player';
      case 'resources':
        return this.resources ? this.resources.list().map((r) => `${r.state === 'started' ? '●' : '○'} ${r.name} v${r.version}`).join('\n') : '(no resources dir)';
      case 'ensure': case 'start': {
        const r = this.resources && this.resources.start(rest[0]);
        return r && r.ok ? `started ${rest[0]}` : `error: ${r ? r.error : 'no resources'}`;
      }
      case 'stop': {
        const r = this.resources && this.resources.stop(rest[0]);
        return r && r.ok ? `stopped ${rest[0]}` : `error: ${r ? r.error : 'no resources'}`;
      }
      case 'restart': {
        const r = this.resources && this.resources.restart(rest[0]);
        return r && r.ok ? `restarted ${rest[0]}` : `error: ${r ? r.error : 'no resources'}`;
      }
      case 'quit': case 'exit':
        if (this.onQuit) this.onQuit();
        return 'shutting down';
      default:
        return `unknown command "${cmd}" — try: help`;
    }
  }
}

module.exports = { GameServer, SPAWN };
