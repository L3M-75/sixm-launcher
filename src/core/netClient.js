/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, version 3. See the LICENSE file for details.
 */
'use strict';
/* Vendored copy of 6m-platform/src/client.js — keep in sync with ~/workspace/projects/6m-platform. */
/**
 * 6M client net layer. Used by the launcher (real session from the server
 * browser / direct connect), by test bots, and later by the native in-game
 * component, which will speak the same protocol (docs/PROTOCOL.md).
 *
 * Events: welcome(info), reject(reason, details), deferral({stage,message,
 * position,queueSize,discordInvite}) — allowlist check / queue updates on
 * the connecting screen, playerJoined(player),
 * playerLeft({playerId,name,reason}), snapshot(snap), chat(msg),
 * system(text), teleport(pos), entitySpawn(entity), entityDespawn(id),
 * resourceEvent({event,data}), kick(reason), latency(ms), close, error(err),
 * resourceCache({downloaded,cached,bytes}) — content-cache sync finished.
 *
 * Content cache (FiveM-style): pass cacheDir and the client sends its
 * cached resource hashes in hello; the server transfers only changed
 * resource files, which are hash-verified and stored under
 * cacheDir/<resource>/<path> for reuse on the next connect.
 */
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { PROTOCOL_VERSION, DEFAULT_GAME_PORT, encode, createLineParser } = require('./protocol');

class SixMClient extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.name = opts.name || 'Player';
    this.identifiers = opts.identifiers || [];
    this.cacheDir = opts.cacheDir || null;
    this.logger = opts.logger || console;
    this.resourceContent = [];
    this.cacheStats = null;
    this._incomingFiles = new Map(); // resource/path -> {chunks:[],sha256}
    this._syncWaiters = [];
    this.socket = null;
    this.playerId = null;
    this.queue = null; // {position, queueSize, message} while waiting in queue
    this.lastDeferral = null;
    this.serverInfo = null;
    this.players = new Map();
    this.entities = new Map();
    this.clientScripts = [];
    this.latency = null;
    this.state = { pos: [0, 0, 72], rot: [0, 0, 0], vel: [0, 0, 0], health: 200 };
    this.seq = 0;
    this.pingTimer = null;
  }

  get connected() { return !!this.socket && this.playerId !== null; }

  connect(host, port = DEFAULT_GAME_PORT, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host, port });
      this.socket = socket;
      socket.setNoDelay(true);
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`connect timeout to ${host}:${port}`));
      }, timeoutMs);
      let settled = false;
      const push = createLineParser((msg) => {
        if (!settled && msg.type === 'deferral') {
          // Allowlist check / queue: server is working on us — the connect
          // timeout no longer applies (queue waits can be long).
          clearTimeout(timer);
          this.lastDeferral = msg;
          this.queue = msg.stage === 'queue'
            ? { position: msg.position, queueSize: msg.queueSize, message: msg.message }
            : null;
          this.emit('deferral', msg);
          if (msg.stage === 'queue') this.emit('queue', this.queue);
          return;
        }
        if (!settled && msg.type === 'welcome') {
          settled = true;
          clearTimeout(timer);
          this.queue = null;
          this.onWelcome(msg);
          resolve(msg);
          return;
        }
        if (!settled && msg.type === 'reject') {
          settled = true;
          clearTimeout(timer);
          this.queue = null;
          const err = new Error(msg.reason);
          err.code = msg.code || null;
          err.discordInvite = msg.discordInvite || null;
          this.emit('reject', msg.reason, msg);
          socket.end();
          reject(err);
          return;
        }
        this.onMessage(msg);
      });
      socket.on('data', push);
      socket.on('connect', () => {
        const hello = { type: 'hello', protocol: PROTOCOL_VERSION, name: this.name, identifiers: this.identifiers };
        if (this.cacheDir) hello.resourceCache = this.scanCache();
        this.send(hello);
      });
      socket.on('error', (err) => {
        if (!settled) { settled = true; clearTimeout(timer); reject(err); }
        if (this.listenerCount('error')) this.emit('error', err);
      });
      socket.on('close', () => {
        clearInterval(this.pingTimer);
        clearTimeout(timer);
        const wasConnected = this.playerId !== null;
        this.playerId = null;
        this.queue = null;
        this.socket = null;
        if (!settled) {
          settled = true;
          reject(new Error('connection closed while connecting (cancelled or server went away)'));
        }
        if (wasConnected) this.emit('close');
      });
    });
  }

  onWelcome(msg) {
    this.playerId = msg.playerId;
    this.serverInfo = msg.server;
    this.clientScripts = msg.clientScripts || [];
    this.resourceContent = msg.resourceContent || [];
    this.players.clear();
    for (const p of msg.players || []) this.players.set(p.id, p);
    this.entities.clear();
    for (const e of msg.entities || []) this.entities.set(e.id, e);
    const me = this.players.get(this.playerId);
    if (me) this.state.pos = [...me.pos];
    this.pingTimer = setInterval(() => this.measurePing(), 5000);
    this.measurePing();
    this.emit('welcome', msg);
  }

  onMessage(msg) {
    switch (msg.type) {
      case 'playerJoined':
        this.players.set(msg.player.id, msg.player);
        this.emit('playerJoined', msg.player);
        break;
      case 'playerLeft':
        this.players.delete(msg.playerId);
        this.emit('playerLeft', msg);
        break;
      case 'snapshot':
        for (const p of msg.players) this.players.set(p.id, p);
        this.entities.clear();
        for (const e of msg.entities || []) this.entities.set(e.id, e);
        this.emit('snapshot', msg);
        break;
      case 'chat': this.emit('chat', msg); break;
      case 'system': this.emit('system', msg.text); break;
      case 'teleport':
        this.state.pos = [...msg.pos];
        this.emit('teleport', msg.pos);
        break;
      case 'entitySpawn':
        this.entities.set(msg.entity.id, msg.entity);
        this.emit('entitySpawn', msg.entity);
        break;
      case 'entityDespawn':
        this.entities.delete(msg.entityId);
        this.emit('entityDespawn', msg.entityId);
        break;
      case 'resourceEvent': this.emit('resourceEvent', msg); break;
      case 'resourceFile': this.onResourceFile(msg); break;
      case 'resourceSync': this.onResourceSync(msg); break;
      case 'kick': this.emit('kick', msg.reason); break;
      case 'ping': this.send({ type: 'pong', t: msg.t }); break;
      case 'pong':
        this.latency = Math.max(0, Date.now() - Number(msg.t));
        this.emit('latency', this.latency);
        break;
      default: break;
    }
  }

  /* ---------------- content cache ---------------- */

  /** Hash every cached resource file: {resource: {path: sha256}}. */
  scanCache() {
    const out = {};
    if (!this.cacheDir || !fs.existsSync(this.cacheDir)) return out;
    const walk = (dir, base, acc) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, base, acc);
        else if (e.isFile()) {
          const rel = path.relative(base, full).split(path.sep).join('/');
          acc[rel] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
        }
      }
    };
    for (const e of fs.readdirSync(this.cacheDir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      out[e.name] = {};
      walk(path.join(this.cacheDir, e.name), path.join(this.cacheDir, e.name), out[e.name]);
    }
    return out;
  }

  onResourceFile(msg) {
    const key = msg.resource + '/' + msg.path;
    if (!this._incomingFiles.has(key)) {
      this._incomingFiles.set(key, { resource: msg.resource, path: msg.path, sha256: msg.sha256, chunks: new Array(msg.chunks) });
    }
    const entry = this._incomingFiles.get(key);
    entry.chunks[msg.chunk] = Buffer.from(msg.data, 'base64');
    if (entry.chunks.some((c) => c === undefined)) return;
    this._incomingFiles.delete(key);
    const buf = Buffer.concat(entry.chunks);
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    if (hash !== entry.sha256) {
      this.logger.error(`[cache] ${key} failed hash verification — not cached`);
      return;
    }
    if (this.cacheDir && !entry.path.split('/').includes('..')) {
      const dest = path.join(this.cacheDir, entry.resource, entry.path);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
    }
  }

  onResourceSync(msg) {
    this.cacheStats = { downloaded: msg.downloaded || [], cached: msg.cached || [], bytes: msg.bytes || 0 };
    this.logger.log(`[cache] ${this.cacheStats.cached.length} cache hit(s), ` +
      `${this.cacheStats.downloaded.length} file(s) downloaded (${this.cacheStats.bytes} bytes)`);
    // Client scripts now come from the verified local cache.
    if (this.cacheDir) {
      const scripts = [];
      for (const entry of this.resourceContent) {
        for (const rel of entry.clientScripts || []) {
          const file = path.join(this.cacheDir, entry.resource, rel);
          if (fs.existsSync(file)) {
            scripts.push({ resource: entry.resource, path: rel, code: fs.readFileSync(file, 'utf8') });
          }
        }
      }
      if (scripts.length) this.clientScripts = scripts;
    }
    this.emit('resourceCache', this.cacheStats);
    for (const resolve of this._syncWaiters.splice(0)) resolve(this.cacheStats);
  }

  /** Resolves when the content-cache sync finishes (immediately if done). */
  waitForResourceSync(timeoutMs = 10000) {
    if (this.cacheStats) return Promise.resolve(this.cacheStats);
    if (!this.cacheDir) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(this.cacheStats), timeoutMs);
      this._syncWaiters.push((stats) => { clearTimeout(timer); resolve(stats); });
    });
  }

  send(msg) {
    if (this.socket && !this.socket.destroyed) this.socket.write(encode(msg));
  }

  /** Send local player state. Native client will call this per frame/tick. */
  sendState(state = {}) {
    Object.assign(this.state, state);
    this.send({ type: 'state', seq: ++this.seq, ...this.state });
  }

  sendChat(text) { this.send({ type: 'chat', text: String(text) }); }
  sendCommand(name, args = []) { this.send({ type: 'command', name, args }); }
  measurePing() { this.send({ type: 'ping', t: Date.now() }); }

  /**
   * Run resource client scripts in a small sandbox. In the native phase
   * these run inside the game client with the full natives API; here they
   * get SixM.on(event, fn) for server resource events + console.
   * Returns how many scripts ran. Opt-in: caller decides to trust a server.
   */
  executeClientScripts() {
    let ran = 0;
    for (const script of this.clientScripts) {
      const sandbox = {
        console,
        SixM: {
          on: (event, fn) => this.on('resourceEvent', (m) => { if (m.event === event) fn(m.data); }),
          log: (...a) => console.log(`[client:${script.resource}]`, ...a),
        },
      };
      vm.runInNewContext(script.code, sandbox, { filename: `${script.resource}/${script.path}`, timeout: 1000 });
      ran += 1;
    }
    return ran;
  }

  disconnect() {
    clearInterval(this.pingTimer);
    if (this.socket) this.socket.destroy(); // also cancels a queued connection
    this.socket = null;
    this.playerId = null;
    this.queue = null;
  }
}

/** Fetch the live server list from a master server. Throws if unreachable. */
async function fetchServerList(masterUrl, timeoutMs = 3000) {
  const res = await fetch(masterUrl.replace(/\/$/, '') + '/servers', {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error('master HTTP ' + res.status);
  const body = await res.json();
  return body.servers || [];
}

module.exports = { SixMClient, fetchServerList };
