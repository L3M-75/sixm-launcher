#!/usr/bin/env node
/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, version 3. See the LICENSE file for details.
 */
'use strict';
/**
 * Publish a SixM update (owner tool).
 *
 *   npm run make-update -- --channel stable --version 0.2.0 --dir ./release \
 *       --out ../6m-platform/updates --notes "What's new…"
 *   npm run make-update -- --gen-keys        # create signing keypair once
 *   npm run make-update -- ... --sign-key ./sixm-update-private.pem
 *
 * Copies the release folder into <out>/<channel>/files/, writes a hashed
 * (and optionally Ed25519-signed) <out>/<channel>/manifest.json. Then serve
 * <out> with 6m-platform's update server or upload it to any static host /
 * GitHub Releases — clients only need the base URL (docs/UPDATES.md).
 */
const fs = require('node:fs');
const path = require('node:path');
const { buildManifest, generateSigningKeys } = require('../src/core/updater');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2);
    if (key === 'gen-keys') { out.genKeys = true; continue; }
    out[key] = argv[++i];
  }
  return out;
}

function makeUpdate({ dir, out, channel = 'stable', version, notes = '', signKeyPem = null }) {
  if (!dir || !fs.existsSync(dir)) throw new Error(`release dir not found: ${dir}`);
  if (!out) throw new Error('--out is required (update service root)');
  const manifest = buildManifest({ dir, channel, version, notes, signKeyPem });
  const channelDir = path.join(out, channel);
  const filesDir = path.join(channelDir, 'files');
  fs.rmSync(filesDir, { recursive: true, force: true });
  fs.mkdirSync(filesDir, { recursive: true });
  for (const f of manifest.files) {
    const dest = path.join(filesDir, f.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(dir, f.path), dest);
  }
  fs.writeFileSync(path.join(channelDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  try {
    if (args.genKeys) {
      const { publicKeyPem, privateKeyPem } = generateSigningKeys();
      fs.writeFileSync('sixm-update-private.pem', privateKeyPem, { mode: 0o600 });
      fs.writeFileSync('sixm-update-public.pem', publicKeyPem);
      console.log('Wrote sixm-update-private.pem (KEEP SECRET — signs updates) and sixm-update-public.pem (ship in launcher config).');
      process.exit(0);
    }
    const signKeyPem = args['sign-key'] ? fs.readFileSync(args['sign-key'], 'utf8') : null;
    const manifest = makeUpdate({
      dir: args.dir, out: args.out, channel: args.channel || 'stable',
      version: args.version, notes: args.notes || '', signKeyPem,
    });
    const bytes = manifest.files.reduce((n, f) => n + f.size, 0);
    console.log(`Published SixM ${manifest.version} to ${args.channel || 'stable'}: ` +
      `${manifest.files.length} files, ${(bytes / 1024).toFixed(1)} KiB` +
      (manifest.signature ? ', signed' : ', unsigned (hashes only)'));
    console.log(`Manifest: ${path.join(args.out, manifest.channel, 'manifest.json')}`);
  } catch (err) {
    console.error('make-update failed: ' + err.message);
    console.error('Usage: npm run make-update -- --channel stable|canary --version x.y.z --dir <release> --out <updates-root> [--notes "..."] [--sign-key key.pem]');
    process.exit(1);
  }
}

module.exports = { makeUpdate, parseArgs };
