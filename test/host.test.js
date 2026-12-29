/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { HostManager, validateHostOptions } = require('../src/core/hostServer');
const { LauncherSession } = require('../src/core/session');
const { mergeConfig } = require('../src/core/config');

test('validateHostOptions clamps and rejects bad ports', () => {
  assert.equal(validateHostOptions({ port: 80 }).ok, false);
  const v = validateHostOptions({ name: '  RP  ', maxPlayers: 9999, port: 30120, mode: 'nope' });
  assert.equal(v.ok, true);
  assert.equal(v.value.name, 'RP');
  assert.equal(v.value.maxPlayers, 256);
  assert.equal(v.value.mode, 'freeroam');
});

test('config keeps history/host/showSamples, master empty by default', () => {
  const c = mergeConfig({ showSamples: true, history: [{ host: '1.2.3.4', port: 30120, name: 'x' }, { bad: 1 }],
    host: { name: 'Mine', port: 30125, maxPlayers: 16, mode: 'racing', allowlist: true } });
  assert.equal(c.masterUrl, '');
  assert.equal(c.showSamples, true);
  assert.equal(c.history.length, 1);
  assert.equal(c.host.name, 'Mine');
  assert.equal(c.host.port, 30125);
});

test('host mode: real server starts, client joins, chat + console work', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sixm-host-'));
  const host = new HostManager({ baseDir: dir });
  const started = await host.start({ name: 'Test Host', maxPlayers: 8, port: 80, mode: 'freeroam' })
    .catch((e) => ({ ok: false, error: e.message }));
  // Port 0 is rejected by validation (user-facing range); use a high port.
  assert.equal(started.ok, false);
  const res = await host.start({ name: 'Test Host', maxPlayers: 8, port: 39120, mode: 'freeroam' });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.status.running, true);
  assert.equal(res.status.localAddress, '127.0.0.1:39120');
  const dup = await host.start({ name: 'Again', port: 39121 });
  assert.equal(dup.ok, false);

  const session = new LauncherSession({});
  const joined = await session.connect({ host: '127.0.0.1', port: 39120, name: 'Test Host', playerName: 'Owner' });
  assert.equal(joined.ok, true);
  const st = host.status();
  assert.equal(st.players.length, 1);
  assert.equal(st.players[0].name, 'Owner');
  const cmd = host.command('say welcome');
  assert.equal(cmd.ok, true);
  assert.ok(host.status().chat.some((c) => c.text === 'welcome'));
  session.disconnect();
  const stopped = await host.stop();
  assert.equal(stopped.status.running, false);
});
