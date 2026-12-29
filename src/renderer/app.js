/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, version 3. See the LICENSE file for details.
 */
'use strict';
/* 6M launcher renderer. Works in Electron (window.sixm bridge) and in the
   browser dev preview (HTTP API from scripts/dev-server.js). */

const httpApi = {
  getConfig: () => fetch('/api/config').then((r) => r.json()),
  discoverGame: () => fetch('/api/discover').then((r) => r.json()),
  saveConfig: (cfg) => fetch('/api/config', { method: 'POST', body: JSON.stringify(cfg) }).then((r) => r.json()),
  sampleServers: () => fetch('/api/servers').then((r) => r.json()),
  listServers: () => fetch('/api/server-list').then((r) => r.json()),
  connectServer: (payload) => fetch('/api/connect', { method: 'POST', body: JSON.stringify(payload) }).then((r) => r.json()),
  disconnectServer: () => fetch('/api/disconnect', { method: 'POST', body: '{}' }).then((r) => r.json()),
  sessionStatus: () => fetch('/api/session').then((r) => r.json()),
  pickFolder: async () => window.prompt('Enter your game files folder path:'),
  validateFolder: (dir, exe) => fetch('/api/validate?path=' + encodeURIComponent(dir || '') + (exe ? '&exe=' + encodeURIComponent(exe) : '')).then((r) => r.json()),
  directConnect: (input) => fetch('/api/direct', { method: 'POST', body: JSON.stringify({ input }) }).then((r) => r.json()),
  play: (payload) => fetch('/api/play', { method: 'POST', body: JSON.stringify(payload) }).then((r) => r.json()),
  updateStatus: () => fetch('/api/update/status').then((r) => r.json()),
  checkUpdate: () => fetch('/api/update/check', { method: 'POST', body: '{}' }).then((r) => r.json()),
  applyUpdate: () => fetch('/api/update/apply', { method: 'POST', body: '{}' }).then((r) => r.json()),
  rollbackUpdate: () => fetch('/api/update/rollback', { method: 'POST', body: '{}' }).then((r) => r.json()),
  restartApp: () => fetch('/api/restart', { method: 'POST', body: '{}' }).then((r) => r.json()),
};
const api = window.sixm || httpApi;
const $ = (id) => document.getElementById(id);

let config = null;
let sampleServers = [];
let listSource = 'sample'; // 'master' = live list replaces samples
let folderCheck = { ok: false, errors: [], warnings: [] };
const srvState = { query: '', mode: 'all', sort: 'players', hideFull: false, hideEmpty: false };

function setStatus(id, msg, kind) {
  const el = $(id);
  el.textContent = msg || '';
  el.className = 'status' + (kind ? ' ' + kind : '');
}

let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => { config = await api.saveConfig(config); }, 250);
}

function allServers() {
  const customIds = new Set(config.customServers.map((s) => s.id));
  return [...config.customServers, ...sampleServers.filter((s) => !customIds.has(s.id))];
}
function selectedServer() {
  return allServers().find((s) => s.id === config.lastServerId) || null;
}

/* ---------- Setup / first run ---------- */
// Populate an executable picker from a folder check; shown when the folder
// has executables to choose from. Returns the currently selected exe name.
function fillExePicker(selectId, labelId, check) {
  const sel = $(selectId);
  const exes = check.executables || [];
  sel.innerHTML = exes.map((e) =>
    '<option value="' + escapeHtml(e) + '">' + escapeHtml(e) + '</option>').join('');
  if (check.exeName) sel.value = check.exeName;
  const show = exes.length > 0;
  sel.classList.toggle('hidden', !show);
  $(labelId).classList.toggle('hidden', !show);
  return show ? sel.value : '';
}
function folderStatusText(check) {
  const parts = [];
  if (check.exePath) parts.push('✓ Game found: ' + check.exePath);
  if (check.warnings.length) parts.push('⚠ ' + check.warnings.join(' '));
  if (check.note) parts.push(check.note);
  return parts.join(' ');
}
async function validateSetupPath() {
  const dir = $('setup-path').value.trim();
  if (!dir) { setStatus('setup-status', ''); $('setup-continue').disabled = true; return; }
  folderCheck = await api.validateFolder(dir, $('setup-exe').value || undefined);
  if (folderCheck.ok) {
    fillExePicker('setup-exe', 'setup-exe-label', folderCheck);
    setStatus('setup-status', folderStatusText(folderCheck),
      (folderCheck.note || folderCheck.warnings.length) ? 'warn' : 'ok');
    $('setup-continue').disabled = false;
  } else {
    fillExePicker('setup-exe', 'setup-exe-label', { executables: [] });
    setStatus('setup-status', '✗ ' + folderCheck.errors.join(' '), 'err');
    $('setup-continue').disabled = true;
  }
}

async function init() {
  // Auto-discovery first: if SBT (or a handoff arg/shared config) already
  // knows the game path, skip first-run setup entirely.
  let discovery = null;
  try {
    const res = await api.discoverGame();
    config = res.config; discovery = res.discovery;
  } catch { config = await api.getConfig(); }
  await autoUpdateOnLaunch();
  await refreshServerList();
  if (config.gameFolder) folderCheck = await api.validateFolder(config.gameFolder, config.gameExe || undefined);

  if (!config.setupComplete || !folderCheck.ok) {
    $('setup').classList.remove('hidden');
    if (config.gameFolder) { $('setup-path').value = config.gameFolder; validateSetupPath(); }
  } else {
    enterShell();
    if (discovery && discovery.server) {
      const parsed = await api.directConnect(discovery.server).catch(() => null);
      if (parsed && parsed.ok) {
        if (!config.customServers.some((s) => s.id === parsed.server.id)) {
          config.customServers.push(parsed.server);
        }
        config.lastServerId = parsed.server.id;
        persist(); renderAll();
      }
    }
  }
  bindEvents();
}

async function refreshServerList() {
  try {
    const res = await api.listServers();
    listSource = res.source;
    sampleServers = res.servers;
  } catch {
    listSource = 'sample';
    sampleServers = await api.sampleServers();
  }
}

function enterShell() {
  $('setup').classList.add('hidden');
  $('shell').classList.remove('hidden');
  renderAll();
}

/* ---------- Updates (FiveM-style) ---------- */
let updateInfo = null; // last check result

function fmtBytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KiB', 'MiB', 'GiB']; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return n.toFixed(i ? 1 : 0) + ' ' + u[i];
}

async function autoUpdateOnLaunch() {
  try {
    const st = await api.updateStatus();
    renderUpdateStatus(st);
    if (!st.autoUpdate) return;
    const check = await api.checkUpdate();
    updateInfo = check;
    if (check.ok && check.updateAvailable) {
      showUpdating(check);
      await runApply();
    } else if (!check.ok) {
      setStatus('dl-status', '⚠ ' + check.error, 'warn'); // offline: keep playing
    }
    renderUpdateStatus(await api.updateStatus());
  } catch { /* update service unreachable at launch: never block the launcher */ }
}

function showUpdating(check) {
  $('updating').classList.remove('hidden');
  $('upd-title').textContent = 'Updating SixM to v' + check.version + '…';
  $('upd-file').textContent = check.downloadCount + ' file(s) · ' + fmtBytes(check.downloadBytes) +
    ' · channel ' + check.channel;
  $('upd-restart').classList.add('hidden');
  $('upd-close').classList.add('hidden');
  setStatus('upd-status', '');
}

function renderProgress(p) {
  if (!p) return;
  const pct = p.bytesTotal ? Math.min(100, Math.round((p.bytesDone / p.bytesTotal) * 100)) : 0;
  $('upd-bar-fill').style.width = pct + '%';
  $('dl-bar').classList.remove('hidden');
  $('dl-bar-fill').style.width = pct + '%';
  $('upd-pct').textContent = pct + '%';
  $('upd-speed').textContent = p.speedBps ? fmtBytes(p.speedBps) + '/s' : '';
  $('upd-eta').textContent = p.etaSec != null && p.phase === 'downloading' ? '~' + p.etaSec + 's left' : '';
  if (p.file) $('upd-file').textContent = 'Downloading ' + p.file + ' (' + (p.fileIndex + 1) + '/' + p.fileCount + ')';
  $('dl-progress-text').textContent = p.phase === 'downloading'
    ? fmtBytes(p.bytesDone) + ' / ' + fmtBytes(p.bytesTotal) + ' · ' + fmtBytes(p.speedBps || 0) + '/s'
    : p.phase;
}

async function runApply() {
  const poll = setInterval(async () => {
    try { renderProgress((await api.updateStatus()).progress); } catch { /* keep polling */ }
  }, 250);
  let res;
  try { res = await api.applyUpdate(); } finally { clearInterval(poll); }
  const st = await api.updateStatus();
  renderProgress(st.progress);
  renderUpdateStatus(st);
  if (res.ok && res.updateAvailable) {
    $('upd-title').textContent = 'SixM updated to v' + res.version;
    $('upd-file').textContent = res.notes || 'Update installed.';
    setStatus('upd-status', '✓ Update installed and verified. Restart to use the new version.', 'ok');
    $('upd-restart').classList.remove('hidden');
    $('upd-close').classList.remove('hidden');
    setStatus('dl-status', '✓ Updated to v' + res.version + ' — restart SixM to finish.', 'ok');
  } else if (res.ok) {
    $('updating').classList.add('hidden');
    setStatus('dl-status', '✓ SixM is up to date (v' + res.version + ').', 'ok');
  } else {
    setStatus('upd-status', '✗ ' + (res.error || 'Update failed.'), 'err');
    $('upd-close').classList.remove('hidden');
    setStatus('dl-status', '✗ ' + (res.error || 'Update failed.'), 'err');
  }
  return res;
}

function renderUpdateStatus(st) {
  if (!st) return;
  $('dl-version').textContent = st.version;
  $('dl-channel').textContent = st.channel;
  $('dl-lastcheck').textContent = st.lastCheck ? new Date(st.lastCheck).toLocaleString() : 'never';
  if (st.lastNotes) {
    $('dl-notes').textContent = st.lastNotes;
    $('whats-new').textContent = 'v' + st.version + ': ' + st.lastNotes;
  }
  $('dl-rollback').classList.toggle('hidden', !st.previousVersion);
  if (st.previousVersion) $('dl-rollback').textContent = 'Roll back to v' + st.previousVersion;
  $('dl-history').innerHTML = (st.history && st.history.length)
    ? st.history.slice().reverse().map((h) =>
        '<div class="dl-row"><span>v' + escapeHtml(h.version) + ' (' + escapeHtml(h.channel) + ')</span>' +
        '<span class="muted">' + new Date(h.at).toLocaleString() + '</span></div>').join('')
    : '<p class="muted">No updates installed yet.</p>';
  const rail = document.querySelector('.rail .version');
  if (rail) rail.textContent = 'SixM Launcher v' + st.version + ' · ' + st.channel;
}

async function manualCheck(statusId) {
  setStatus(statusId, 'Checking for updates…');
  const check = await api.checkUpdate();
  updateInfo = check;
  renderUpdateStatus(await api.updateStatus());
  if (!check.ok) { setStatus(statusId, '⚠ ' + check.error, 'warn'); return check; }
  if (check.updateAvailable) {
    setStatus(statusId, '⬇ Update available: v' + check.version + ' (' + check.downloadCount +
      ' file(s), ' + fmtBytes(check.downloadBytes) + ')' + (check.notes ? ' — ' + check.notes : ''), 'warn');
    $('dl-apply').classList.remove('hidden');
    $('dl-apply').textContent = 'Download & install v' + check.version;
  } else {
    setStatus(statusId, '✓ SixM is up to date (v' + check.version + ', ' + check.channel + ').', 'ok');
    $('dl-apply').classList.add('hidden');
  }
  return check;
}

/* ---------- Rendering ---------- */
function renderAll() {
  $('rail-profile').textContent = '👤 ' + config.profile.name;
  $('play-folder').textContent = config.gameFolder || '—';
  const isSbt = config.gameSource === 'sbt' || config.gameSource === 'arg' || config.gameSource === 'shared';
  setStatus('play-folder-state',
    folderCheck.exePath || config.launchExe
      ? '✓ Ready to play: ' + (isSbt && config.launchExe ? 'SBT (' + config.launchExe + ')'
          : folderCheck.exeName + (folderCheck.note ? ' — ' + folderCheck.note : ''))
      : (folderCheck.ok ? '⚠ No game executable selected yet (Settings).'
                        : '✗ ' + (folderCheck.errors[0] || 'Not set up')),
    (folderCheck.exePath && !folderCheck.note) || (isSbt && config.launchExe) ? 'ok' : 'warn');
  const sel = selectedServer();
  $('play-selected').textContent = sel
    ? 'Selected server: ' + sel.name + ' (' + sel.host + ':' + sel.port + ')'
    : 'No server selected — pick one from Servers, or just launch the game.';
  renderServers();
  renderSettings();
  renderProfile();
}

function filteredServers() {
  const q = srvState.query.trim().toLowerCase();
  const favs = new Set(config.favorites);
  const out = allServers().filter((s) => {
    if (srvState.mode === 'favorites' && !favs.has(s.id)) return false;
    if (srvState.mode === 'allowlist' && !s.allowlist) return false;
    if (srvState.mode !== 'all' && srvState.mode !== 'favorites' && srvState.mode !== 'allowlist' && s.mode !== srvState.mode) return false;
    if (srvState.hideFull && s.players >= s.maxPlayers) return false;
    if (srvState.hideEmpty && s.players <= 0) return false;
    if (q && !(s.name + ' ' + s.host + ' ' + (s.tags || []).join(' ')).toLowerCase().includes(q)) return false;
    return true;
  });
  const by = {
    players: (a, b) => b.players - a.players,
    ping: (a, b) => a.ping - b.ping,
    name: (a, b) => a.name.localeCompare(b.name),
  };
  return out.sort(by[srvState.sort] || by.players);
}

function renderServers() {
  const list = filteredServers();
  $('srv-count').textContent = list.length + ' server(s)' + (listSource === 'master' ? ' — live from master' : ' — SAMPLE list (master unreachable; run: npm run demo in 6m-platform)');
  $('srv-list').innerHTML = list.map((s) => {
    const fav = config.favorites.includes(s.id);
    const pct = s.maxPlayers ? Math.min(100, Math.round((s.players / s.maxPlayers) * 100)) : 0;
    return '<div class="srv' + (s.id === config.lastServerId ? ' selected' : '') + '" data-id="' + s.id + '">' +
      '<button class="star' + (fav ? ' fav' : '') + '" data-fav="' + s.id + '" title="Favorite">★</button>' +
      '<div class="info"><div class="name">' + escapeHtml(s.name) + '</div>' +
      '<div class="meta"><span class="tag">' + s.mode + '</span>' +
      (s.allowlist ? '<span class="tag allowlist">🔒 Allowlist</span>' : '') +
      (s.queue ? '<span class="tag">Queue: ' + s.queue + '</span>' : '') +
      (s.tags || []).map((t) => '<span class="tag">' + escapeHtml(t) + '</span>').join('') +
      s.host + ':' + s.port + '</div></div>' +
      '<div class="players"><div>' + s.players + ' / ' + s.maxPlayers + '</div>' +
      '<div class="bar"><i style="width:' + pct + '%"></i></div></div>' +
      '<div class="ping">' + (s.ping ? s.ping + ' ms' : '—') + '</div>' +
      '<button class="btn primary" data-connect="' + s.id + '">Connect</button></div>';
  }).join('') || '<p class="muted">No servers match your filters.</p>';
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderSettings() {
  const st = config.settings;
  $('set-folder').value = config.gameFolder || '';
  $('set-resolution').value = st.resolution;
  $('set-quality').value = st.quality;
  $('set-fpscap').value = st.fpsCap;
  $('set-vsync').checked = st.vsync;
  $('set-master').value = st.masterVolume; $('v-master').textContent = st.masterVolume + '%';
  $('set-music').value = st.musicVolume; $('v-music').textContent = st.musicVolume + '%';
  $('set-voice').value = st.voiceVolume; $('v-voice').textContent = st.voiceVolume + '%';
  $('set-mic').checked = st.micEnabled;
  $('set-ptt').value = st.pushToTalkKey;
  $('set-language').value = st.language;
  $('set-channel').value = config.updateChannel || 'stable';
  $('set-autoupdate').checked = config.autoUpdate !== false;
}

function renderProfile() {
  $('profile-name').value = config.profile.name;
  $('profile-discord').value = config.profile.discordId || '';
  $('profile-avatar').textContent = (config.profile.name[0] || 'P').toUpperCase();
  $('profile-avatar').style.background = config.profile.avatarColor;
  $('profile-favs').textContent = config.favorites.length;
}

/* ---------- Actions ---------- */
async function doPlay(statusId) {
  if (!folderCheck.exePath && !config.launchExe) {
    setStatus(statusId, '✗ Select a game folder with an executable first (Settings).', 'err');
    return;
  }
  const sel = selectedServer();
  if (sel && !sel.sample) {
    const st = await api.sessionStatus().catch(() => null);
    if (!st || !st.connected) await connectToSelected(statusId);
  }
  setStatus(statusId, 'Launching…');
  const res = await api.play({ serverName: sel ? sel.name : null });
  setStatus(statusId, (res.ok ? '✓ ' : '✗ ') + res.message, res.ok ? 'ok' : 'err');
}

async function connectToSelected(statusId) {
  const sel = selectedServer();
  if (!sel) { setStatus(statusId, 'Select a server first.', 'err'); return false; }
  if (sel.sample) {
    setStatus(statusId, 'This is a SAMPLE entry — start the sandbox (npm run demo in 6m-platform) or direct-connect to a real server.', 'warn');
    return false;
  }
  setStatus(statusId, 'Connecting to ' + sel.name + '…');
  showConnecting(sel);
  const poll = setInterval(pollConnecting, 400);
  let res;
  try {
    res = await api.connectServer({ host: sel.host, port: sel.port, name: sel.name });
  } finally {
    clearInterval(poll);
  }
  if (res.ok) {
    hideConnecting();
    setStatus(statusId, '✓ ' + res.message, 'ok');
    await refreshServerList(); renderServers();
  } else if (res.rejection) {
    // Allowlist/Discord rejection stays on the connecting screen, FiveM-style.
    showRejection(sel, res.rejection);
    setStatus(statusId, '✗ ' + res.message, 'err');
  } else {
    hideConnecting();
    setStatus(statusId, '✗ ' + res.message, 'err');
  }
  return res.ok;
}

async function addDirect(input, statusId) {
  const res = await api.directConnect(input);
  if (!res.ok) { setStatus(statusId, '✗ ' + res.error, 'err'); return; }
  if (!config.customServers.some((s) => s.id === res.server.id)) {
    config.customServers.push(res.server);
  }
  config.lastServerId = res.server.id;
  persist();
  setStatus(statusId, '✓ Server saved & selected: ' + res.server.name, 'ok');
  renderAll();
}


/* ---------- Connecting screen (allowlist check / queue) ---------- */
function showConnecting(sel) {
  $('connecting').classList.remove('hidden');
  $('conn-title').textContent = 'Connecting to ' + sel.name;
  $('conn-message').textContent = sel.allowlist ? 'Checking allowlist…' : 'Connecting…';
  $('conn-queue').classList.add('hidden');
  $('conn-discord').classList.add('hidden');
  setStatus('conn-status', '');
  $('conn-cancel').textContent = 'Cancel';
}
function hideConnecting() { $('connecting').classList.add('hidden'); }
async function pollConnecting() {
  try {
    const st = await api.sessionStatus();
    const c = st && st.connecting;
    if (!c) return;
    $('conn-message').textContent = c.message || 'Connecting…';
    if (c.stage === 'queue' && c.position) {
      $('conn-queue').textContent = '#' + c.position + ' in queue';
      $('conn-queue').classList.remove('hidden');
    } else {
      $('conn-queue').classList.add('hidden');
    }
    if (c.discordInvite) {
      $('conn-discord').href = c.discordInvite;
      $('conn-discord').classList.remove('hidden');
    }
  } catch { /* status poll is best-effort */ }
}
function showRejection(sel, rejection) {
  $('connecting').classList.remove('hidden');
  $('conn-title').textContent = rejection.code === 'allowlist'
    ? '🔒 Allowlist required' : 'Could not connect';
  $('conn-message').textContent = rejection.reason;
  $('conn-queue').classList.add('hidden');
  if (rejection.discordInvite) {
    $('conn-discord').href = rejection.discordInvite;
    $('conn-discord').classList.remove('hidden');
  } else {
    $('conn-discord').classList.add('hidden');
  }
  setStatus('conn-status',
    rejection.code === 'allowlist' && !config.profile.discordId
      ? 'Tip: link your Discord ID in Profile, then reconnect.'
      : '', 'warn');
  $('conn-cancel').textContent = 'Close';
}

function bindEvents() {
  // Setup
  $('setup-path').addEventListener('input', validateSetupPath);
  $('setup-browse').addEventListener('click', async () => {
    const dir = await api.pickFolder();
    if (dir) { $('setup-path').value = dir; validateSetupPath(); }
  });
  $('setup-exe').addEventListener('change', validateSetupPath);
  $('setup-continue').addEventListener('click', async () => {
    config.gameFolder = $('setup-path').value.trim();
    config.gameExe = $('setup-exe').value || folderCheck.exeName || '';
    config.launchExe = ''; config.gameSource = 'manual';
    config.setupComplete = true;
    config = await api.saveConfig(config);
    folderCheck = await api.validateFolder(config.gameFolder, config.gameExe || undefined);
    enterShell();
  });

  // Nav
  document.querySelectorAll('.nav').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.page').forEach((p) =>
        p.classList.toggle('active', p.id === 'page-' + btn.dataset.page));
    });
  });

  // Play
  $('play-btn').addEventListener('click', () => doPlay('play-status'));
  $('quick-btn').addEventListener('click', () => addDirect($('quick-ip').value, 'quick-status'));

  // Servers
  $('srv-search').addEventListener('input', (e) => { srvState.query = e.target.value; renderServers(); });
  $('srv-sort').addEventListener('change', (e) => { srvState.sort = e.target.value; renderServers(); });
  $('srv-hidefull').addEventListener('change', (e) => { srvState.hideFull = e.target.checked; renderServers(); });
  $('srv-hideempty').addEventListener('change', (e) => { srvState.hideEmpty = e.target.checked; renderServers(); });
  document.querySelectorAll('#srv-modes .chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('#srv-modes .chip').forEach((c) => c.classList.toggle('active', c === chip));
      srvState.mode = chip.dataset.mode;
      renderServers();
    });
  });
  $('srv-direct-btn').addEventListener('click', () => addDirect($('srv-direct').value, 'srv-status'));
  $('srv-list').addEventListener('click', (e) => {
    const favId = e.target.dataset && e.target.dataset.fav;
    const connectId = e.target.dataset && e.target.dataset.connect;
    if (favId) {
      config.favorites = config.favorites.includes(favId)
        ? config.favorites.filter((f) => f !== favId)
        : [...config.favorites, favId];
      persist(); renderServers(); renderProfile();
    }
    if (connectId) {
      config.lastServerId = connectId;
      persist(); renderAll();
      connectToSelected('srv-status');
    }
  });

  // Downloads & updates
  $('dl-check').addEventListener('click', () => manualCheck('dl-status'));
  $('dl-apply').addEventListener('click', async () => {
    if (updateInfo) showUpdating(updateInfo);
    $('dl-apply').classList.add('hidden');
    await runApply();
  });
  $('dl-rollback').addEventListener('click', async () => {
    const res = await api.rollbackUpdate();
    renderUpdateStatus(await api.updateStatus());
    setStatus('dl-status', res.ok
      ? '✓ Rolled back to v' + res.version + ' — restart SixM to finish.'
      : '✗ ' + res.error, res.ok ? 'ok' : 'err');
  });
  $('upd-restart').addEventListener('click', () => api.restartApp());
  $('upd-close').addEventListener('click', () => $('updating').classList.add('hidden'));
  $('set-check-update').addEventListener('click', () => manualCheck('set-update-status'));
  $('set-channel').addEventListener('change', async (e) => {
    config.updateChannel = e.target.value;
    config = await api.saveConfig(config);
    renderUpdateStatus(await api.updateStatus());
    manualCheck('set-update-status');
  });
  $('set-autoupdate').addEventListener('change', (e) => {
    config.autoUpdate = e.target.checked;
    persist();
    setStatus('set-status', '✓ Saved', 'ok');
  });

  // Settings
  $('set-browse').addEventListener('click', async () => {
    const dir = await api.pickFolder();
    if (dir) { $('set-folder').value = dir; $('set-validate').click(); }
  });
  $('set-exe').addEventListener('change', () => $('set-validate').click());
  $('set-validate').addEventListener('click', async () => {
    const dir = $('set-folder').value.trim();
    const sameFolder = dir === config.gameFolder;
    folderCheck = await api.validateFolder(dir,
      ($('set-exe').value && sameFolder ? $('set-exe').value : undefined));
    if (folderCheck.ok) {
      config.gameFolder = dir;
      config.gameExe = folderCheck.exeName || '';
      config.launchExe = ''; config.gameSource = 'manual';
      config.setupComplete = true;
      persist();
      fillExePicker('set-exe', 'set-exe-label', folderCheck);
      setStatus('set-folder-status', folderStatusText(folderCheck),
        (folderCheck.note || folderCheck.warnings.length) ? 'warn' : 'ok');
    } else {
      fillExePicker('set-exe', 'set-exe-label', { executables: [] });
      setStatus('set-folder-status', '✗ ' + folderCheck.errors.join(' '), 'err');
    }
    renderAll();
  });
  const bindSetting = (id, key, parse) => {
    $(id).addEventListener('input', (e) => {
      config.settings[key] = parse ? parse(e.target) : e.target.value;
      persist(); renderSettingsLabels();
      setStatus('set-status', '✓ Saved', 'ok');
    });
  };
  bindSetting('set-resolution', 'resolution');
  bindSetting('set-quality', 'quality');
  bindSetting('set-fpscap', 'fpsCap', (el) => Math.max(0, Number(el.value) || 0));
  bindSetting('set-vsync', 'vsync', (el) => el.checked);
  bindSetting('set-master', 'masterVolume', (el) => Number(el.value));
  bindSetting('set-music', 'musicVolume', (el) => Number(el.value));
  bindSetting('set-voice', 'voiceVolume', (el) => Number(el.value));
  bindSetting('set-mic', 'micEnabled', (el) => el.checked);
  bindSetting('set-ptt', 'pushToTalkKey');
  bindSetting('set-language', 'language');

  // Connecting screen cancel (also leaves the queue)
  $('conn-cancel').addEventListener('click', async () => {
    hideConnecting();
    try { await api.disconnectServer(); } catch { /* already gone */ }
  });

  // Profile
  $('profile-discord-save').addEventListener('click', () => {
    const id = $('profile-discord').value.trim();
    if (id && !/^\d{5,25}$/.test(id)) {
      setStatus('profile-status', '✗ Discord user ID must be 5–25 digits (Developer Mode → Copy User ID).', 'err');
      return;
    }
    config.profile.discordId = id;
    persist(); renderProfile();
    setStatus('profile-status', id ? '✓ Discord linked: ' + id : '✓ Discord unlinked.', 'ok');
  });
  $('profile-save').addEventListener('click', () => {
    const name = $('profile-name').value.trim();
    if (!name) { setStatus('profile-status', '✗ Name cannot be empty.', 'err'); return; }
    config.profile.name = name;
    persist(); renderAll();
    setStatus('profile-status', '✓ Profile saved.', 'ok');
  });
}

function renderSettingsLabels() {
  $('v-master').textContent = config.settings.masterVolume + '%';
  $('v-music').textContent = config.settings.musicVolume + '%';
  $('v-voice').textContent = config.settings.voiceVolume + '%';
}

init();
