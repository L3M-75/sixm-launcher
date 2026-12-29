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
 * SixM bootstrapper stub — the small process that makes self-update work
 * on Windows, where a running .exe cannot overwrite itself.
 *
 * Pattern (same idea FiveM uses): the launcher downloads + verifies the
 * update into a staging dir, writes .sixm-pending-update.json, starts this
 * stub, and exits. The stub waits for the launcher PID to die, swaps the
 * staged files in (atomically, with rollback), then relaunches the
 * launcher. Content-only updates don't need the stub and apply in-process.
 *
 *   node scripts/bootstrapper.js --install <dir> [--wait-pid <pid>] \
 *       [--relaunch "<command>"] [--base-url <url>] [--channel stable]
 *
 * In the shipped Windows build this file is packaged as a tiny standalone
 * SixM-Bootstrapper.exe that is never itself updated in place.
 */
const { spawn } = require('node:child_process');
const { Updater } = require('../src/core/updater');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[++i];
  }
  return out;
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function waitForPidExit(pid, timeoutMs = 30000) {
  const started = Date.now();
  while (pidAlive(pid)) {
    if (Date.now() - started > timeoutMs) throw new Error(`launcher pid ${pid} did not exit in time`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function runBootstrapper({ installDir, waitPid = null, relaunch = null, baseUrl = '', channel = 'stable', logger = console }) {
  if (waitPid) await waitForPidExit(Number(waitPid));
  const updater = new Updater({ installDir, baseUrl, channel, logger });
  const result = updater.applyPending();
  if (result.applied) logger.log(`[bootstrapper] applied pending update -> v${result.version}`);
  else logger.log('[bootstrapper] no pending update');
  if (relaunch) {
    const child = spawn(relaunch, { shell: true, detached: true, stdio: 'ignore' });
    child.unref();
    logger.log('[bootstrapper] relaunched: ' + relaunch);
  }
  return result;
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.install) {
    console.error('Usage: node scripts/bootstrapper.js --install <dir> [--wait-pid <pid>] [--relaunch "<cmd>"]');
    process.exit(1);
  }
  runBootstrapper({
    installDir: args.install, waitPid: args['wait-pid'],
    relaunch: args.relaunch, baseUrl: args['base-url'] || '', channel: args.channel || 'stable',
  }).catch((err) => { console.error('[bootstrapper] failed: ' + err.message); process.exit(1); });
}

module.exports = { runBootstrapper, waitForPidExit };
