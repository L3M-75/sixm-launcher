/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, version 3. See the LICENSE file for details.
 */
'use strict';
/**
 * Launcher update glue shared by Electron main and the dev preview.
 * Owns one Updater pointed at the managed client install dir; config
 * (updateUrl / updateChannel / autoUpdate) is read fresh per operation so
 * Settings changes apply immediately.
 */
const path = require('node:path');
const { Updater } = require('./updater');

class UpdateService {
  constructor({ installDir, getConfig, logger = console }) {
    this.installDir = installDir;
    this.getConfig = getConfig;
    this.logger = logger;
    this.updater = null;
    this.applying = false;
    this.lastResult = null;
  }

  current() {
    const cfg = this.getConfig();
    if (!this.updater || this.updater.baseUrl !== cfg.updateUrl.replace(/\/$/, '') ||
        this.updater.channel !== cfg.updateChannel) {
      const progress = this.updater ? this.updater.progress : null;
      this.updater = new Updater({
        installDir: this.installDir, baseUrl: cfg.updateUrl,
        channel: cfg.updateChannel, logger: this.logger,
      });
      this.updater.progress = progress;
    }
    return this.updater;
  }

  status() {
    const cfg = this.getConfig();
    return {
      ...this.current().status(),
      autoUpdate: cfg.autoUpdate !== false,
      applying: this.applying,
      lastResult: this.lastResult,
      installDir: this.installDir,
    };
  }

  async check() {
    const res = await this.current().check();
    const { plan, manifest, ...pub } = res; // keep IPC payload small
    return pub;
  }

  /** FiveM-style: download changed files, verify, apply. Progress via status(). */
  async apply() {
    if (this.applying) return { ok: false, error: 'An update is already in progress.' };
    this.applying = true;
    try {
      const res = await this.current().update();
      this.lastResult = res;
      return res;
    } catch (err) {
      this.lastResult = { ok: false, error: err.message };
      return this.lastResult;
    } finally {
      this.applying = false;
    }
  }

  rollback() {
    const res = this.current().rollback();
    this.lastResult = res;
    return res;
  }
}

function defaultInstallDir(userDataDir) {
  return path.join(userDataDir, 'client');
}

module.exports = { UpdateService, defaultInstallDir };
