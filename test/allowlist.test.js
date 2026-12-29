/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, version 3. See the LICENSE file for details.
 */
'use strict';
/** Launcher allowlist UI logic: badge/filter data, Discord linking, queue/rejection session state. */
const { test } = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const { mergeConfig } = require('../src/core/config');
const { SAMPLE_SERVERS, filterServers } = require('../src/core/servers');
const { LauncherSession, listServers } = require('../src/core/session');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('filterServers allowlist mode shows only allowlisted servers', () => {
  const out = filterServers(SAMPLE_SERVERS, { mode: 'allowlist' });
  assert.ok(out.length >= 1 && out.every((s) => s.allowlist));
  const mixed = filterServers([
    { id: 'a', name: 'Open', host: 'h', port: 1, mode: 'freeroam', players: 5, maxPlayers: 64, ping: 1, tags: [] },
    { id: 'b', name: 'Gated RP', host: 'h', port: 2, mode: 'roleplay', players: 5, maxPlayers: 64, ping: 1, tags: [], allowlist: true },
  ], { allowlistOnly: true });
  assert.deepEqual(mixed.map((s) => s.id), ['b']);
});

test('profile discordId persists when valid, garbage is dropped', () => {
  const ok = mergeConfig({ profile: { name: 'Add', discordId: '123456789012345678' } });
  assert.equal(ok.profile.discordId, '123456789012345678');
  const bad = mergeConfig({ profile: { name: 'Add', discordId: 'not-an-id' } });
  assert.equal(bad.profile.discordId, '');
  assert.equal(mergeConfig(null).profile.discordId, '');
});

/** Minimal fake 6M server: runs a script of replies to hello. */
function fakeServer(onHello) {
  const server = net.createServer((socket) => {
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString();
      let idx;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx); buf = buf.slice(idx + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.type === 'hello') onHello(socket, msg);
      }
    });
    socket.on('error', () => {});
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}
const send = (socket, msg) => socket.write(JSON.stringify(msg) + '\n');

test('session sends discord identifier, tracks queue deferral, then connects', async () => {
  let helloSeen = null;
  const { server, port } = await fakeServer((socket, msg) => {
    helloSeen = msg;
    send(socket, { type: 'deferral', stage: 'checking', message: 'Checking allowlist…' });
    setTimeout(() => send(socket, {
      type: 'deferral', stage: 'queue', position: 2, queueSize: 3,
      message: 'Server is full — you are #2 in the queue. Please wait…',
      discordInvite: 'https://discord.gg/testrp',
    }), 30);
    setTimeout(() => send(socket, {
      type: 'welcome', playerId: 7,
      server: { name: 'Gated RP', maxPlayers: 64, allowlist: true },
      players: [{ id: 7, name: 'Add', pos: [0, 0, 72] }], entities: [],
      clientScripts: [], resourceContent: [], resources: [],
    }), 120);
  });
  try {
    const session = new LauncherSession({});
    const joining = session.connect({
      host: '127.0.0.1', port, name: 'Gated RP',
      playerName: 'Add', discordId: '123456789012345678',
    });
    await sleep(70);
    const mid = session.status();
    assert.equal(mid.connected, false);
    assert.equal(mid.connecting.stage, 'queue');
    assert.equal(mid.connecting.position, 2);
    assert.equal(mid.connecting.discordInvite, 'https://discord.gg/testrp');
    const res = await joining;
    assert.equal(res.ok, true);
    assert.ok(helloSeen.identifiers.includes('discord:123456789012345678'));
    assert.equal(session.status().connecting, null);
    assert.equal(session.status().connected, true);
    session.disconnect();
  } finally { server.close(); }
});

test('session surfaces allowlist rejection with invite for the connecting screen', async () => {
  const { server, port } = await fakeServer((socket) => {
    send(socket, {
      type: 'reject', code: 'allowlist',
      reason: 'This server is allowlisted. Apply in our Discord: https://discord.gg/testrp',
      discordInvite: 'https://discord.gg/testrp',
    });
    socket.end();
  });
  try {
    const session = new LauncherSession({});
    const err = await session.connect({
      host: '127.0.0.1', port, name: 'Gated RP', playerName: 'Add', discordId: '',
    }).then(() => null, (e) => e);
    assert.match(err.message, /allowlisted/);
    assert.equal(err.rejection.code, 'allowlist');
    assert.equal(err.rejection.discordInvite, 'https://discord.gg/testrp');
    assert.equal(session.status().rejection.code, 'allowlist');
    assert.equal(session.status().connecting, null);
  } finally { server.close(); }
});

test('listServers is honest when master is unreachable (no fake samples)', async () => {
  const res = await listServers('http://127.0.0.1:1');
  assert.equal(res.source, 'offline');
  assert.deepEqual(res.servers, []);
  const none = await listServers('');
  assert.equal(none.source, 'none');
  // SAMPLE placeholders carry no fake player counts or ping.
  assert.ok(SAMPLE_SERVERS.every((s) => s.players === null && s.ping === null));
  assert.ok(SAMPLE_SERVERS.some((s) => s.allowlist === true));
});
