#!/usr/bin/env node
/*
 * SixM Launcher — Copyright (C) 2026 L3M-75
 * SPDX-License-Identifier: GPL-3.0-only
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, version 3. See the LICENSE file for details.
 *
 * Cross-platform test runner. `node --test test/*.test.js` relies on the
 * shell expanding the glob, which cmd.exe/PowerShell on Windows do not do,
 * so CI failed with "Could not find 'test/*.test.js'". Enumerate the test
 * files here instead and hand Node explicit paths. Tests run sequentially
 * (--test-concurrency=1): the allowlist suite is timing-sensitive under
 * parallel load.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const testDir = path.join(__dirname, '..', 'test');
const files = fs
  .readdirSync(testDir)
  .filter((name) => name.endsWith('.test.js'))
  .sort()
  .map((name) => path.join(testDir, name));

if (files.length === 0) {
  console.error(`No *.test.js files found in ${testDir}`);
  process.exit(1);
}

const result = spawnSync(
  process.execPath,
  ['--test', '--test-concurrency=1', ...files],
  { stdio: 'inherit' }
);

if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status === null ? 1 : result.status);
