/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, version 3. See the LICENSE file for details.
 */
'use strict';
/**
 * SixM updater core — FiveM-style update experience, original code.
 *
 * Flow (same as players know from FiveM): on launch the client checks an
 * update service for its channel (stable/canary), downloads ONLY changed
 * files with progress, verifies SHA-256 of every file, applies atomically
 * (staging dir + swap, previous version kept for rollback), deletes removed
 * files, then restarts into the new version.
 *
 * The update service is just static files, so it can be hosted anywhere
 * (a folder on a CDN, GitHub Releases, or `6m-platform`'s update server):
 *
 *   <base>/<channel>/manifest.json
 *   <base>/<channel>/files/<path...>        (the release files themselves)
 *
 * Manifest: { app:'sixm', channel, version, releasedAt, notes,
 *             files:[{path,size,sha256}], signature? }
 * `signature` is an optional Ed25519 signature (base64) over the canonical
 * manifest JSON; when a public key is configured the updater REQUIRES a
 * valid signature. Generate manifests with `npm run make-update`.
 *
 * Zero dependencies; shared by Electron main, the dev preview, the
 * bootstrapper stub, and tests.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const CHANNELS = ['stable', 'canary'];
const STATE_FILE = '.sixm-update-state.json';
const PENDING_FILE = '.sixm-pending-update.json';

/* ---------------- hashing / manifest building ---------------- */

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function hashFile(file) {
  return sha256(fs.readFileSync(file));
}

/** Recursively list files under dir as posix-style relative paths. */
function listFiles(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.sixm-')) continue; // updater bookkeeping
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, base, out);
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

/** Build a manifest for a release folder. Used by scripts/make-update.js. */
function buildManifest({ dir, channel = 'stable', version, notes = '', signKeyPem = null }) {
  if (!CHANNELS.includes(channel)) throw new Error(`unknown channel "${channel}" (stable|canary)`);
  if (!version) throw new Error('version is required');
  const files = listFiles(dir).map((rel) => {
    const full = path.join(dir, rel);
    return { path: rel, size: fs.statSync(full).size, sha256: hashFile(full) };
  });
  const manifest = {
    app: 'sixm', channel, version: String(version),
    releasedAt: new Date().toISOString(), notes: String(notes || ''), files,
  };
  if (signKeyPem) manifest.signature = signManifest(manifest, signKeyPem);
  return manifest;
}

function canonicalManifest(manifest) {
  const { signature, ...rest } = manifest;
  return JSON.stringify(rest, Object.keys(rest).sort());
}

function signManifest(manifest, privateKeyPem) {
  return crypto.sign(null, Buffer.from(canonicalManifest(manifest)), privateKeyPem).toString('base64');
}

function verifyManifestSignature(manifest, publicKeyPem) {
  if (!manifest.signature) return false;
  try {
    return crypto.verify(
      null, Buffer.from(canonicalManifest(manifest)), publicKeyPem,
      Buffer.from(manifest.signature, 'base64'));
  } catch { return false; }
}

/** Generate an Ed25519 keypair for signing update manifests. */
function generateSigningKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

/* ---------------- validation / planning ---------------- */

function isSafeRelPath(p) {
  return typeof p === 'string' && p.length > 0 && !p.startsWith('/') &&
    !p.includes('\\') && !p.split('/').includes('..') && !/^[a-zA-Z]:/.test(p);
}

function validateManifest(m) {
  if (!m || typeof m !== 'object') throw new Error('update manifest is not an object');
  if (m.app !== 'sixm') throw new Error('update manifest is not for SixM');
  if (!CHANNELS.includes(m.channel)) throw new Error(`manifest has unknown channel "${m.channel}"`);
  if (!m.version || typeof m.version !== 'string') throw new Error('manifest missing version');
  if (!Array.isArray(m.files)) throw new Error('manifest missing file list');
  for (const f of m.files) {
    if (!isSafeRelPath(f.path)) throw new Error(`manifest has unsafe path "${f.path}"`);
    if (!Number.isFinite(f.size) || f.size < 0) throw new Error(`manifest file ${f.path} has bad size`);
    if (!/^[0-9a-f]{64}$/.test(f.sha256 || '')) throw new Error(`manifest file ${f.path} has bad sha256`);
  }
  return m;
}

/** Compare dotted versions: -1 / 0 / 1. Non-numeric suffixes sort after. */
function compareVersions(a, b) {
  const pa = String(a).split(/[.-]/); const pb = String(b).split(/[.-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '0'; const y = pb[i] ?? '0';
    const nx = Number(x); const ny = Number(y);
    if (Number.isFinite(nx) && Number.isFinite(ny)) {
      if (nx !== ny) return nx < ny ? -1 : 1;
    } else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * Diff local install state against a manifest.
 * localFiles: { relPath: sha256 }. Returns {download[], remove[], unchanged[]}.
 */
function planUpdate(localFiles, manifest) {
  const download = []; const unchanged = [];
  const wanted = new Set();
  for (const f of manifest.files) {
    wanted.add(f.path);
    if (localFiles[f.path] === f.sha256) unchanged.push(f);
    else download.push(f);
  }
  const remove = Object.keys(localFiles).filter((p) => !wanted.has(p));
  return { download, remove, unchanged };
}

/* ---------------- updater ---------------- */

class Updater {
  /**
   * opts: { installDir, baseUrl, channel='stable', publicKeyPem=null,
   *         fetchImpl=fetch, logger=console, retries=2 }
   * baseUrl points at the update service root; manifest is fetched from
   * <baseUrl>/<channel>/manifest.json and files from <baseUrl>/<channel>/files/.
   */
  constructor(opts = {}) {
    if (!opts.installDir) throw new Error('Updater needs installDir');
    this.installDir = opts.installDir;
    this.baseUrl = String(opts.baseUrl || '').replace(/\/$/, '');
    this.channel = CHANNELS.includes(opts.channel) ? opts.channel : 'stable';
    this.publicKeyPem = opts.publicKeyPem || null;
    this.fetchImpl = opts.fetchImpl || fetch;
    this.logger = opts.logger || console;
    this.retries = opts.retries ?? 2;
    this.progress = null; // live progress snapshot for UI polling
    fs.mkdirSync(this.installDir, { recursive: true });
  }

  statePath() { return path.join(this.installDir, STATE_FILE); }

  loadState() {
    try {
      const s = JSON.parse(fs.readFileSync(this.statePath(), 'utf8'));
      return {
        version: s.version || '0.0.0', channel: s.channel || this.channel,
        files: s.files || {}, lastCheck: s.lastCheck || null,
        lastNotes: s.lastNotes || '', history: Array.isArray(s.history) ? s.history : [],
        previousVersion: s.previousVersion || null, lastUpdate: s.lastUpdate || null,
      };
    } catch {
      return { version: '0.0.0', channel: this.channel, files: {}, lastCheck: null, lastNotes: '', history: [], previousVersion: null };
    }
  }

  saveState(state) {
    fs.writeFileSync(this.statePath(), JSON.stringify(state, null, 2));
  }

  /** Hash what's actually on disk (state file can lie after a crash). */
  scanLocal() {
    const files = {};
    if (!fs.existsSync(this.installDir)) return files;
    for (const rel of listFiles(this.installDir)) {
      files[rel] = hashFile(path.join(this.installDir, rel));
    }
    return files;
  }

  status() {
    const s = this.loadState();
    return {
      version: s.version, channel: this.channel, baseUrl: this.baseUrl,
      lastCheck: s.lastCheck, lastNotes: s.lastNotes,
      history: s.history.slice(-10), previousVersion: s.previousVersion,
      progress: this.progress,
      pendingRestart: fs.existsSync(path.join(this.installDir, PENDING_FILE)),
    };
  }

  manifestUrl(channel = this.channel) {
    return `${this.baseUrl}/${channel}/manifest.json`;
  }

  fileUrl(channel, relPath) {
    return `${this.baseUrl}/${channel}/files/` + relPath.split('/').map(encodeURIComponent).join('/');
  }

  /**
   * Check the update service. Returns {ok, updateAvailable, version,
   * currentVersion, notes, downloadCount, downloadBytes, removeCount, plan,
   * manifest} or {ok:false, error} when offline/unreachable — never throws
   * for network problems, so launch can continue offline like FiveM does
   * with a clear status.
   */
  async check(channel = this.channel) {
    const state = this.loadState();
    let manifest;
    try {
      const res = await this.fetchImpl(this.manifestUrl(channel), {
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) throw new Error('update service HTTP ' + res.status);
      manifest = validateManifest(await res.json());
    } catch (err) {
      return { ok: false, error: `Could not reach the update service (${err.message}). You can keep playing offline; updates will retry next launch.` };
    }
    if (manifest.channel !== channel) {
      return { ok: false, error: `Manifest channel mismatch: asked ${channel}, got ${manifest.channel}.` };
    }
    if (this.publicKeyPem && !verifyManifestSignature(manifest, this.publicKeyPem)) {
      return { ok: false, error: 'Update manifest signature is missing or invalid — refusing to update.' };
    }
    const plan = planUpdate(this.scanLocal(), manifest);
    const newer = compareVersions(manifest.version, state.version) > 0;
    const updateAvailable = newer || plan.download.length > 0 || plan.remove.length > 0;
    state.lastCheck = new Date().toISOString();
    this.saveState(state);
    return {
      ok: true, updateAvailable, channel,
      version: manifest.version, currentVersion: state.version,
      notes: manifest.notes || '', releasedAt: manifest.releasedAt || null,
      downloadCount: plan.download.length,
      downloadBytes: plan.download.reduce((n, f) => n + f.size, 0),
      removeCount: plan.remove.length, unchangedCount: plan.unchanged.length,
      plan, manifest,
    };
  }

  /**
   * Download + verify changed files into a staging dir. Does not touch the
   * live install. onProgress({phase,file,fileIndex,fileCount,bytesDone,
   * bytesTotal,speedBps,etaSec}) is called as bytes arrive.
   */
  async stage(checkResult, onProgress = () => {}) {
    const { manifest, plan } = checkResult;
    const staging = path.join(this.installDir, `.sixm-staging-${manifest.version}`);
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });
    const bytesTotal = plan.download.reduce((n, f) => n + f.size, 0);
    let bytesDone = 0;
    const started = Date.now();
    const emit = (phase, file, fileIndex) => {
      const elapsed = Math.max(0.001, (Date.now() - started) / 1000);
      const speedBps = bytesDone / elapsed;
      this.progress = {
        phase, file: file || null, fileIndex, fileCount: plan.download.length,
        bytesDone, bytesTotal, speedBps: Math.round(speedBps),
        etaSec: speedBps > 0 ? Math.ceil((bytesTotal - bytesDone) / speedBps) : null,
        version: manifest.version, channel: manifest.channel,
      };
      onProgress(this.progress);
    };
    try {
      for (let i = 0; i < plan.download.length; i++) {
        const f = plan.download[i];
        emit('downloading', f.path, i);
        const buf = await this.downloadFile(manifest.channel, f, (n) => {
          bytesDone += n; emit('downloading', f.path, i);
        });
        if (buf.length !== f.size || sha256(buf) !== f.sha256) {
          throw new Error(`Downloaded file ${f.path} failed verification (corrupt download) — update aborted, your current version is untouched.`);
        }
        const dest = path.join(staging, f.path);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, buf);
      }
      emit('staged', null, plan.download.length);
      return { staging, manifest, plan };
    } catch (err) {
      fs.rmSync(staging, { recursive: true, force: true });
      this.progress = { phase: 'error', error: err.message, version: manifest.version };
      throw err;
    }
  }

  async downloadFile(channel, file, onBytes) {
    let lastErr;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        const res = await this.fetchImpl(this.fileUrl(channel, file.path), {
          signal: AbortSignal.timeout(120000),
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const chunks = [];
        if (res.body && res.body.getReader) {
          const reader = res.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(Buffer.from(value));
            if (onBytes) onBytes(value.length);
          }
        } else {
          const buf = Buffer.from(await res.arrayBuffer());
          chunks.push(buf);
          if (onBytes) onBytes(buf.length);
        }
        return Buffer.concat(chunks);
      } catch (err) {
        lastErr = err;
        // Bytes counted for a failed attempt would skew progress; callers
        // only use it for display, and verification is the real gate.
      }
    }
    throw new Error(`Failed to download ${file.path}: ${lastErr.message}`);
  }

  /**
   * Atomically swap staged files into the install: current managed files
   * move to a backup dir first, staged files move in, removed files are
   * deleted (they live on in the backup), state is written last. Any
   * failure mid-swap rolls back from the backup — never half-applied.
   */
  applyStaged(staged) {
    const { staging, manifest, plan } = staged;
    const state = this.loadState();
    const backup = path.join(this.installDir, `.sixm-backup-${state.version}`);
    fs.rmSync(backup, { recursive: true, force: true });
    fs.mkdirSync(backup, { recursive: true });
    const movedIn = [];
    try {
      // Back up every file we are about to replace or remove.
      for (const f of [...plan.download, ...plan.remove.map((p) => ({ path: p }))]) {
        const live = path.join(this.installDir, f.path);
        if (fs.existsSync(live)) {
          const dest = path.join(backup, f.path);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.renameSync(live, dest);
        }
      }
      // Move staged files in.
      for (const f of plan.download) {
        const dest = path.join(this.installDir, f.path);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.renameSync(path.join(staging, f.path), dest);
        movedIn.push(f.path);
      }
      fs.rmSync(staging, { recursive: true, force: true });
      const files = {};
      for (const f of manifest.files) files[f.path] = f.sha256;
      const next = {
        version: manifest.version, channel: manifest.channel, files,
        lastCheck: state.lastCheck, lastNotes: manifest.notes || '',
        previousVersion: state.version !== '0.0.0' ? state.version : null,
        // Which paths this update touched, so rollback only undoes those
        // (unchanged files were never backed up and must stay put).
        lastUpdate: {
          downloaded: plan.download.map((f) => f.path),
          removed: [...plan.remove],
        },
        history: [...state.history, {
          version: manifest.version, channel: manifest.channel,
          at: new Date().toISOString(), notes: manifest.notes || '',
          downloaded: plan.download.length, removed: plan.remove.length,
        }].slice(-20),
      };
      this.saveState(next);
      this.progress = { phase: 'applied', version: manifest.version, channel: manifest.channel, bytesDone: 0, bytesTotal: 0 };
      return { ok: true, version: manifest.version, previousVersion: next.previousVersion, notes: manifest.notes || '' };
    } catch (err) {
      // Roll back: remove anything moved in, restore backup.
      for (const rel of movedIn) fs.rmSync(path.join(this.installDir, rel), { force: true });
      if (fs.existsSync(backup)) {
        for (const rel of listFiles(backup)) {
          const dest = path.join(this.installDir, rel);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.renameSync(path.join(backup, rel), dest);
        }
      }
      fs.rmSync(staging, { recursive: true, force: true });
      this.progress = { phase: 'error', error: err.message };
      throw new Error(`Update failed while applying (${err.message}) — rolled back to ${state.version}.`);
    }
  }

  /** Full FiveM-style update: check → stage → apply. */
  async update(onProgress = () => {}) {
    const check = await this.check();
    if (!check.ok) return check;
    if (!check.updateAvailable) {
      this.progress = { phase: 'up-to-date', version: check.version };
      return { ok: true, updateAvailable: false, version: check.version, notes: check.notes };
    }
    const staged = await this.stage(check, onProgress);
    const applied = this.applyStaged(staged);
    return { ok: true, updateAvailable: true, restartRequired: true, ...applied };
  }

  /**
   * Defer the swap to the bootstrapper (needed on Windows when the running
   * launcher .exe itself is being replaced — a running exe cannot overwrite
   * itself). Downloads/verifies now, writes a pending descriptor; the stub
   * applies it after this process exits, then relaunches.
   */
  async stageForBootstrapper(onProgress = () => {}) {
    const check = await this.check();
    if (!check.ok) return check;
    if (!check.updateAvailable) return { ok: true, updateAvailable: false, version: check.version };
    const staged = await this.stage(check, onProgress);
    const pending = {
      staging: path.basename(staged.staging),
      manifest: staged.manifest,
      plan: {
        download: staged.plan.download,
        remove: staged.plan.remove,
      },
      stagedAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(this.installDir, PENDING_FILE), JSON.stringify(pending, null, 2));
    return { ok: true, updateAvailable: true, pendingRestart: true, version: check.version, notes: check.notes };
  }

  /** Apply a pending bootstrapper update, if one is staged. */
  applyPending() {
    const pendingPath = path.join(this.installDir, PENDING_FILE);
    if (!fs.existsSync(pendingPath)) return { ok: true, applied: false };
    const pending = JSON.parse(fs.readFileSync(pendingPath, 'utf8'));
    const result = this.applyStaged({
      staging: path.join(this.installDir, pending.staging),
      manifest: pending.manifest, plan: pending.plan,
    });
    fs.rmSync(pendingPath, { force: true });
    return { ok: true, applied: true, ...result };
  }

  /** Roll back to the previous version kept in the backup dir. */
  rollback() {
    const state = this.loadState();
    if (!state.previousVersion) return { ok: false, error: 'No previous version to roll back to.' };
    const backup = path.join(this.installDir, `.sixm-backup-${state.previousVersion}`);
    if (!fs.existsSync(backup)) return { ok: false, error: 'Backup of the previous version is missing.' };
    // Undo only what the last update touched: delete files it downloaded
    // (new + replaced), then restore the backup (replaced + removed).
    // Unchanged files were never backed up and stay exactly as they are.
    const touched = state.lastUpdate && Array.isArray(state.lastUpdate.downloaded)
      ? state.lastUpdate.downloaded : Object.keys(state.files);
    for (const rel of touched) {
      fs.rmSync(path.join(this.installDir, rel), { force: true });
    }
    for (const rel of listFiles(backup)) {
      const dest = path.join(this.installDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.renameSync(path.join(backup, rel), dest);
    }
    fs.rmSync(backup, { recursive: true, force: true });
    const files = this.scanLocal();
    const next = {
      ...state, version: state.previousVersion, files, previousVersion: null, lastUpdate: null,
      history: [...state.history, {
        version: state.previousVersion, channel: state.channel,
        at: new Date().toISOString(), notes: 'Rolled back', downloaded: 0, removed: 0,
      }].slice(-20),
    };
    this.saveState(next);
    this.progress = { phase: 'rolled-back', version: next.version };
    return { ok: true, version: next.version };
  }
}

module.exports = {
  CHANNELS, Updater, buildManifest, validateManifest, planUpdate,
  compareVersions, sha256, hashFile, listFiles, isSafeRelPath,
  signManifest, verifyManifestSignature, generateSigningKeys,
};
