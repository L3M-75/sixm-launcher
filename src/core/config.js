/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, version 3. See the LICENSE file for details.
 */
'use strict';
/** 6M launcher config: defaults, merge, and (de)serialization helpers. */

const DEFAULT_CONFIG = Object.freeze({
  gameFolder: '',
  gameExe: '', // chosen main executable inside gameFolder ('' = auto-detect)
  launchExe: '', // full path Play spawns when set (e.g. SBT sbt.exe)
  gameSource: '', // '' | arg | shared | sbt | manual — how the game was found
  profile: { name: 'Player', avatarColor: '#e10600', discordId: '' }, // linked Discord user id (allowlist servers)
  settings: {
    resolution: '1920x1080',
    quality: 'high', // low | medium | high | ultra
    fpsCap: 0, // 0 = uncapped
    vsync: false,
    masterVolume: 80,
    musicVolume: 50,
    voiceVolume: 80,
    micEnabled: true,
    pushToTalkKey: 'N',
    language: 'en', // en | ar
  },
  favorites: [], // server ids
  history: [], // recently connected {id,name,host,port,at} (max 20)
  showSamples: false, // SAMPLE placeholder servers hidden by default
  host: { name: 'My SixM Server', maxPlayers: 32, port: 30120, mode: 'freeroam', allowlist: false },
  customServers: [], // {id,name,host,port,mode,players,maxPlayers,ping,tags}
  lastServerId: null,
  masterUrl: '', // public master list URL (empty = none yet; set in Settings)
  updateUrl: 'http://127.0.0.1:30111', // SixM update service (static manifest host)
  updateChannel: 'stable', // stable | canary
  autoUpdate: true, // check + apply on launch, FiveM-style
  setupComplete: false,
});

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Deep-merge stored config over defaults, ignoring unknown/garbage values. */
function mergeConfig(stored) {
  const out = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  if (!isPlainObject(stored)) return out;

  if (typeof stored.gameFolder === 'string') out.gameFolder = stored.gameFolder;
  if (typeof stored.gameExe === 'string') out.gameExe = stored.gameExe;
  if (typeof stored.launchExe === 'string') out.launchExe = stored.launchExe;
  if (['arg','shared','sbt','manual'].includes(stored.gameSource)) out.gameSource = stored.gameSource;
  if (typeof stored.setupComplete === 'boolean') out.setupComplete = stored.setupComplete;
  if (typeof stored.lastServerId === 'string' || stored.lastServerId === null) {
    out.lastServerId = stored.lastServerId;
  }
  if (typeof stored.masterUrl === 'string') out.masterUrl = stored.masterUrl.trim();
  if (typeof stored.showSamples === 'boolean') out.showSamples = stored.showSamples;
  if (Array.isArray(stored.history)) {
    out.history = stored.history.filter((h) => isPlainObject(h) &&
      typeof h.host === 'string' && Number.isFinite(Number(h.port))).slice(0, 20);
  }
  if (isPlainObject(stored.host)) {
    if (typeof stored.host.name === 'string' && stored.host.name.trim()) out.host.name = stored.host.name.trim().slice(0, 64);
    if (Number.isFinite(Number(stored.host.maxPlayers))) out.host.maxPlayers = Math.max(2, Math.min(256, Number(stored.host.maxPlayers)));
    if (Number.isFinite(Number(stored.host.port))) out.host.port = Math.max(1024, Math.min(65535, Number(stored.host.port)));
    if (['roleplay','racing','drift','freeroam'].includes(stored.host.mode)) out.host.mode = stored.host.mode;
    if (typeof stored.host.allowlist === 'boolean') out.host.allowlist = stored.host.allowlist;
  }
  if (typeof stored.updateUrl === 'string' && stored.updateUrl) out.updateUrl = stored.updateUrl;
  if (['stable', 'canary'].includes(stored.updateChannel)) out.updateChannel = stored.updateChannel;
  if (typeof stored.autoUpdate === 'boolean') out.autoUpdate = stored.autoUpdate;
  if (Array.isArray(stored.favorites)) {
    out.favorites = stored.favorites.filter((x) => typeof x === 'string');
  }
  if (Array.isArray(stored.customServers)) {
    out.customServers = stored.customServers.filter(
      (s) => isPlainObject(s) && typeof s.host === 'string' && typeof s.name === 'string'
    );
  }
  if (isPlainObject(stored.profile)) {
    if (typeof stored.profile.name === 'string' && stored.profile.name.trim()) {
      out.profile.name = stored.profile.name.trim().slice(0, 32);
    }
    if (typeof stored.profile.avatarColor === 'string') {
      out.profile.avatarColor = stored.profile.avatarColor;
    }
    if (typeof stored.profile.discordId === 'string') {
      const id = stored.profile.discordId.trim();
      out.profile.discordId = /^\d{5,25}$/.test(id) ? id : '';
    }
  }
  if (isPlainObject(stored.settings)) {
    for (const key of Object.keys(out.settings)) {
      const v = stored.settings[key];
      if (v !== undefined && typeof v === typeof out.settings[key]) {
        out.settings[key] = v;
      }
    }
    out.settings.masterVolume = clampVolume(out.settings.masterVolume);
    out.settings.musicVolume = clampVolume(out.settings.musicVolume);
    out.settings.voiceVolume = clampVolume(out.settings.voiceVolume);
    if (!['low', 'medium', 'high', 'ultra'].includes(out.settings.quality)) {
      out.settings.quality = 'high';
    }
    if (!['en', 'ar'].includes(out.settings.language)) out.settings.language = 'en';
  }
  return out;
}

function clampVolume(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 80;
  return Math.min(100, Math.max(0, Math.round(n)));
}

module.exports = { DEFAULT_CONFIG, mergeConfig };
