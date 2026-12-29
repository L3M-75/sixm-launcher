/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, version 3. See the LICENSE file for details.
 */
'use strict';
/* Vendored copy of 6m-platform/src/protocol.js — keep in sync with ~/workspace/projects/6m-platform. */
/**
 * 6M wire protocol v1.
 *
 * Transport: TCP, newline-delimited JSON (NDJSON), UTF-8, one message per
 * line. Chosen because it is trivially implementable from any native client
 * (C++/Rust/C#) later, debuggable with netcat, and has no dependency cost.
 * A future UDP channel for high-frequency state can be added alongside
 * without changing message shapes (see docs/PROTOCOL.md).
 *
 * Every message is an object with a string `type`. The first client message
 * MUST be `hello` carrying `protocol` — the server rejects mismatches.
 */

const PROTOCOL_VERSION = 1;
const DEFAULT_GAME_PORT = 30120; // same convention players know from FiveM
const DEFAULT_MASTER_PORT = 30110;
const MAX_LINE_BYTES = 64 * 1024;

function encode(msg) {
  return JSON.stringify(msg) + '\n';
}

/**
 * Incremental NDJSON parser. Feed it socket chunks; it calls onMessage for
 * each complete JSON object and onError for malformed/oversized input.
 */
function createLineParser(onMessage, onError) {
  let buffer = '';
  return function push(chunk) {
    buffer += chunk.toString('utf8');
    if (buffer.length > MAX_LINE_BYTES && !buffer.includes('\n')) {
      buffer = '';
      if (onError) onError(new Error('message too large'));
      return;
    }
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      if (line.length > MAX_LINE_BYTES) {
        if (onError) onError(new Error('message too large'));
        continue;
      }
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        if (onError) onError(new Error('invalid JSON'));
        continue;
      }
      if (!msg || typeof msg.type !== 'string') {
        if (onError) onError(new Error('message missing type'));
        continue;
      }
      onMessage(msg);
    }
  };
}

const MESSAGE_TYPES = Object.freeze({
  // client -> server
  HELLO: 'hello',       // {protocol, name, identifiers[], resourceCache?{resource:{path:sha256}}}
  STATE: 'state',       // {seq, pos:[x,y,z], rot:[pitch,yaw,roll], vel:[x,y,z], health}
  CHAT: 'chat',         // {text}  ("/cmd args" dispatches a resource command)
  COMMAND: 'command',   // {name, args[]}
  PING: 'ping',         // {t}
  PONG: 'pong',         // {t} reply to server ping
  // server -> client
  WELCOME: 'welcome',   // {playerId, server, players[], entities[], clientScripts[], resourceContent[]}
  REJECT: 'reject',     // {reason, code?, discordInvite?} code: banned|full|allowlist|discord|protocol
  DEFERRAL: 'deferral', // {stage:'checking'|'queue', message, position?, queueSize?, discordInvite?} connecting-screen update, FiveM-style
  PLAYER_JOINED: 'playerJoined', // {player}
  PLAYER_LEFT: 'playerLeft',     // {playerId, name, reason}
  SNAPSHOT: 'snapshot', // {tick, time, players[], entities[]} at tick rate
  CHAT_MSG: 'chat',     // {from, fromId, text, time} (same type both ways)
  SYSTEM: 'system',     // {text}
  TELEPORT: 'teleport', // {pos}
  ENTITY_SPAWN: 'entitySpawn',     // {entity}
  ENTITY_DESPAWN: 'entityDespawn', // {entityId}
  RESOURCE_EVENT: 'resourceEvent', // {event, data} from a server resource
  KICK: 'kick',         // {reason}
  RESOURCE_FILE: 'resourceFile', // {resource,path,sha256,chunk,chunks,data(base64)} content-cache transfer
  RESOURCE_SYNC: 'resourceSync', // {downloaded[{resource,path,bytes}],cached[{resource,path}],bytes} sync complete
});

module.exports = {
  PROTOCOL_VERSION,
  DEFAULT_GAME_PORT,
  DEFAULT_MASTER_PORT,
  MAX_LINE_BYTES,
  encode,
  createLineParser,
  MESSAGE_TYPES,
};
