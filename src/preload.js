/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, version 3. See the LICENSE file for details.
 */
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sixm', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  discoverGame: () => ipcRenderer.invoke('game:discover'),
  saveConfig: (cfg) => ipcRenderer.invoke('config:save', cfg),
  sampleServers: () => ipcRenderer.invoke('servers:sample'),
  listServers: () => ipcRenderer.invoke('servers:list'),
  connectServer: (payload) => ipcRenderer.invoke('server:connect', payload),
  disconnectServer: () => ipcRenderer.invoke('server:disconnect'),
  sessionStatus: () => ipcRenderer.invoke('server:session'),
  pickFolder: () => ipcRenderer.invoke('folder:pick'),
  validateFolder: (dir, exe) => ipcRenderer.invoke('folder:validate', dir, exe),
  directConnect: (input) => ipcRenderer.invoke('server:direct', input),
  play: (payload) => ipcRenderer.invoke('game:play', payload),
  updateStatus: () => ipcRenderer.invoke('update:status'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  applyUpdate: () => ipcRenderer.invoke('update:apply'),
  rollbackUpdate: () => ipcRenderer.invoke('update:rollback'),
  restartApp: () => ipcRenderer.invoke('app:restart'),
  hostStart: (opts) => ipcRenderer.invoke('host:start', opts),
  hostStop: () => ipcRenderer.invoke('host:stop'),
  hostStatus: () => ipcRenderer.invoke('host:status'),
  hostCommand: (line) => ipcRenderer.invoke('host:command', line),
});
