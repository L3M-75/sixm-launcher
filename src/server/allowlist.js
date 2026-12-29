/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * Bundled SixM server core (original implementation by L3M-75).
 */
'use strict';
/**
 * SixM allowlist (whitelist) store — persistent, file-backed.
 *
 * Entries are identifiers in FiveM style: `discord:123456789`,
 * `license:abcdef`, `steam:1100001...`, `sixm:...`, or `name:Ahmed`
 * for a plain display-name entry (weakest — names can be copied, so
 * prefer real identifiers; Discord role gating is in src/discord.js).
 * Stored as JSON so server owners can also edit it by hand:
 *   { "entries": [ { "identifier": "discord:123", "name": "Ahmed",
 *                    "addedAt": "2026-12-29T00:00:00.000Z", "note": "" } ] }
 */
const fs = require('node:fs');
const path = require('node:path');

/** Lowercase the scheme, trim; bare words become name: entries. */
function normalizeIdentifier(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = s.match(/^([A-Za-z][A-Za-z0-9_-]*):(.+)$/);
  if (m) return m[1].toLowerCase() + ':' + m[2].trim();
  return 'name:' + s;
}

/** Extract the Discord user id from an identifier list, or null. */
function discordIdFrom(identifiers) {
  for (const id of identifiers || []) {
    const m = String(id).match(/^discord:(\d{5,25})$/i);
    if (m) return m[1];
  }
  return null;
}

class AllowlistStore {
  /**
   * @param {string|null} file  JSON file to persist to (null = in-memory)
   * @param {Array} seed        initial entries [{identifier,name,note}]
   */
  constructor(file = null, seed = []) {
    this.file = file;
    this.entries = new Map(); // normalized identifier -> entry
    if (file && fs.existsSync(file)) {
      try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        for (const e of data.entries || []) this._put(e, false);
      } catch (err) {
        throw new Error(`allowlist file ${file} is not valid JSON: ${err.message}`);
      }
    }
    for (const e of seed || []) this._put(e, false);
  }

  _put(entry, save = true) {
    const identifier = normalizeIdentifier(entry && entry.identifier);
    if (!identifier) return null;
    const existing = this.entries.get(identifier);
    const out = {
      identifier,
      name: String((entry && entry.name) || (existing && existing.name) || '').slice(0, 64),
      note: String((entry && entry.note) || (existing && existing.note) || '').slice(0, 256),
      addedAt: (existing && existing.addedAt) || (entry && entry.addedAt) || new Date().toISOString(),
    };
    this.entries.set(identifier, out);
    if (save) this.save();
    return out;
  }

  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(path.resolve(this.file)), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ entries: this.list() }, null, 2) + '\n');
    fs.renameSync(tmp, this.file); // atomic-ish replace
  }

  add(identifier, name = '', note = '') {
    return this._put({ identifier, name, note });
  }

  remove(identifier) {
    const key = normalizeIdentifier(identifier);
    const had = this.entries.delete(key);
    if (had) this.save();
    return had;
  }

  has(identifier) {
    return this.entries.has(normalizeIdentifier(identifier));
  }

  list() {
    return [...this.entries.values()].sort((a, b) => a.identifier.localeCompare(b.identifier));
  }

  get size() { return this.entries.size; }

  /**
   * Is this player manually allowlisted? Matches any presented identifier,
   * or a name: entry equal to the display name (case-insensitive).
   * @returns {object|null} the matching entry
   */
  check(identifiers, name) {
    for (const id of identifiers || []) {
      const hit = this.entries.get(normalizeIdentifier(id));
      if (hit) return hit;
    }
    if (name) {
      const hit = this.entries.get('name:' + String(name).trim());
      if (hit) return hit;
      const lower = String(name).trim().toLowerCase();
      for (const e of this.entries.values()) {
        if (e.identifier.startsWith('name:') &&
            e.identifier.slice(5).toLowerCase() === lower) return e;
      }
    }
    return null;
  }
}

module.exports = { AllowlistStore, normalizeIdentifier, discordIdFrom };
