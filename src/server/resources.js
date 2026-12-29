/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * Bundled SixM server core (original implementation by L3M-75).
 */
'use strict';
/**
 * 6M resource system (FiveM-like concept, original implementation).
 *
 * A resource is a folder under resources/ with a 6mmanifest.json:
 *   {
 *     "name": "welcome", "version": "1.0.0", "description": "...",
 *     "serverScripts": ["server.js"],
 *     "clientScripts": ["client.js"],
 *     "dependencies": []
 *   }
 * Server scripts export a function(ctx) (or {start(ctx), stop(ctx)}).
 * ctx API: on(event, fn), registerCommand(name, fn, help), exports(name, fn),
 * callExport(resource, name, ...args), getPlayers(), sendChat(id|null, text),
 * triggerClientEvent(id|null, event, data), kickPlayer(id, reason),
 * teleportPlayer(id, pos), spawnEntity(type, pos, data), despawnEntity(id),
 * log(...), dataDir, resourceName.
 *
 * Events: playerJoined(player), playerLeft(player, reason),
 * chatMessage(player, text) — return false to cancel the broadcast,
 * resourceStart(name), resourceStop(name), serverTick(tick).
 * Commands run from chat "/name args" or a `command` protocol message;
 * handler signature: (player, args) — player is null for server console.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

class ResourceManager {
  constructor(server, resourcesDir, logger = console) {
    this.server = server;
    this.dir = resourcesDir;
    this.log = logger;
    this.resources = new Map(); // name -> record
    this.commands = new Map();  // name -> {resource, fn, help}
    this.discover();
  }

  discover() {
    if (!fs.existsSync(this.dir)) return;
    for (const entry of fs.readdirSync(this.dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(this.dir, entry.name);
      const manifestPath = path.join(dir, '6mmanifest.json');
      if (!fs.existsSync(manifestPath)) continue;
      let manifest;
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      } catch (err) {
        this.log.error(`[resources] bad manifest in ${entry.name}: ${err.message}`);
        continue;
      }
      const name = manifest.name || entry.name;
      if (!this.resources.has(name)) {
        this.resources.set(name, {
          name, dir, manifest, state: 'stopped',
          handlers: [], commandNames: [], exports: new Map(), stopFn: null,
        });
      }
    }
  }

  list() {
    return [...this.resources.values()].map((r) => ({
      name: r.name, state: r.state, version: r.manifest.version || '0.0.0',
      description: r.manifest.description || '',
    }));
  }

  isStarted(name) {
    const r = this.resources.get(name);
    return !!r && r.state === 'started';
  }

  start(name) {
    this.discover();
    const r = this.resources.get(name);
    if (!r) return { ok: false, error: `resource "${name}" not found in ${this.dir}` };
    if (r.state === 'started') return { ok: true, already: true };
    for (const dep of r.manifest.dependencies || []) {
      const res = this.start(dep);
      if (!res.ok) return { ok: false, error: `dependency ${dep}: ${res.error}` };
    }
    const ctx = this.makeContext(r);
    try {
      for (const script of r.manifest.serverScripts || []) {
        const file = path.join(r.dir, script);
        delete require.cache[require.resolve(file)]; // fresh code on restart
        const mod = require(file);
        if (typeof mod === 'function') mod(ctx);
        else if (mod && typeof mod.start === 'function') {
          mod.start(ctx);
          if (typeof mod.stop === 'function') r.stopFn = mod.stop;
        }
      }
    } catch (err) {
      this.cleanup(r);
      return { ok: false, error: `${name} failed to start: ${err.message}` };
    }
    r.state = 'started';
    this.log.log(`[resources] started ${name}`);
    this.emit('resourceStart', name);
    return { ok: true };
  }

  stop(name) {
    const r = this.resources.get(name);
    if (!r || r.state !== 'started') return { ok: false, error: `resource "${name}" is not started` };
    try { if (r.stopFn) r.stopFn(); } catch { /* resource cleanup errors don't block stop */ }
    this.cleanup(r);
    r.state = 'stopped';
    this.log.log(`[resources] stopped ${name}`);
    this.emit('resourceStop', name);
    return { ok: true };
  }

  restart(name) {
    if (this.isStarted(name)) this.stop(name);
    return this.start(name);
  }

  ensureAll(names) {
    const results = [];
    for (const name of names) results.push({ name, ...this.start(name) });
    return results;
  }

  stopAll() {
    for (const r of [...this.resources.values()]) {
      if (r.state === 'started') this.stop(r.name);
    }
  }

  cleanup(r) {
    r.handlers = [];
    for (const cmd of r.commandNames) this.commands.delete(cmd);
    r.commandNames = [];
    r.exports.clear();
    r.stopFn = null;
  }

  emit(event, ...args) {
    let result;
    for (const r of this.resources.values()) {
      if (r.state !== 'started') continue;
      for (const h of r.handlers) {
        if (h.event !== event) continue;
        try {
          const v = h.fn(...args);
          if (v === false) result = false;
        } catch (err) {
          this.log.error(`[resources] ${r.name} handler ${event} error: ${err.message}`);
        }
      }
    }
    return result;
  }

  runCommand(name, player, args) {
    const cmd = this.commands.get(String(name).toLowerCase());
    if (!cmd) return { ok: false, error: `unknown command /${name} — try /help` };
    try {
      cmd.fn(player, args || []);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: `command /${name} error: ${err.message}` };
    }
  }

  commandList() {
    return [...this.commands.entries()].map(([name, c]) => ({ name, help: c.help || '', resource: c.resource }));
  }

  /** Client scripts of started resources, sent to players in `welcome`. */
  clientScripts() {
    const out = [];
    for (const r of this.resources.values()) {
      if (r.state !== 'started') continue;
      for (const script of r.manifest.clientScripts || []) {
        const file = path.join(r.dir, script);
        if (fs.existsSync(file)) {
          out.push({ resource: r.name, path: script, code: fs.readFileSync(file, 'utf8') });
        }
      }
    }
    return out;
  }

  /** Files a connecting client needs locally: client scripts + manifest `files`. */
  clientFiles(r) {
    const wanted = [...(r.manifest.clientScripts || []), ...(r.manifest.files || [])];
    return [...new Set(wanted)].filter((rel) =>
      typeof rel === 'string' && !rel.startsWith('/') && !rel.split('/').includes('..') &&
      fs.existsSync(path.join(r.dir, rel)));
  }

  /**
   * Content manifest for the client cache (FiveM-style): every started
   * resource's client files with size + SHA-256, so the client can reuse
   * unchanged cached files and download only what changed.
   */
  clientContent() {
    const out = [];
    for (const r of this.resources.values()) {
      if (r.state !== 'started') continue;
      const files = this.clientFiles(r).map((rel) => {
        const buf = fs.readFileSync(path.join(r.dir, rel));
        return { path: rel, size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') };
      });
      out.push({
        resource: r.name, version: r.manifest.version || '0.0.0',
        clientScripts: [...(r.manifest.clientScripts || [])], files,
      });
    }
    return out;
  }

  /** Read one client-content file (only files declared for clients). */
  readClientFile(resourceName, rel) {
    const r = this.resources.get(resourceName);
    if (!r || r.state !== 'started') return null;
    if (!this.clientFiles(r).includes(rel)) return null;
    return fs.readFileSync(path.join(r.dir, rel));
  }

  makeContext(r) {
    const server = this.server;
    const dataDir = path.join(r.dir, 'data');
    return {
      resourceName: r.name,
      dataDir,
      on: (event, fn) => { r.handlers.push({ event, fn }); },
      registerCommand: (name, fn, help) => {
        const key = String(name).toLowerCase();
        this.commands.set(key, { resource: r.name, fn, help });
        r.commandNames.push(key);
      },
      exports: (name, fn) => { r.exports.set(name, fn); },
      callExport: (resource, name, ...args) => {
        const target = this.resources.get(resource);
        if (!target || target.state !== 'started' || !target.exports.has(name)) {
          throw new Error(`export ${resource}:${name} not available`);
        }
        return target.exports.get(name)(...args);
      },
      getPlayers: () => server.playerList(),
      getPlayer: (id) => server.publicPlayer(server.players.get(id)),
      sendChat: (playerId, text) => server.sendChat(playerId, text),
      triggerClientEvent: (playerId, event, data) => server.triggerClientEvent(playerId, event, data),
      kickPlayer: (id, reason) => server.kick(id, reason),
      teleportPlayer: (id, pos) => server.teleport(id, pos),
      spawnEntity: (type, pos, data) => server.spawnEntity(type, pos, data),
      despawnEntity: (id) => server.despawnEntity(id),
      log: (...a) => this.log.log(`[${r.name}]`, ...a),
    };
  }
}

module.exports = { ResourceManager };
