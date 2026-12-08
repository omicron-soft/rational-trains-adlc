import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { systemRoot } from '../../lib/system-root.mjs';
import { LEGACY_HOME, LEGACY_MARKS, STATE_HOME } from '../../lib/settings.mjs';
import { FILE, HOMES, readUi, writeUi } from '../../train/watch/ui-settings.mjs';

const CLI = path.join(systemRoot(), 'train/watch/ui-settings.mjs');
const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ui-settings-'));

// protects: #1645 the setting file round-trips under a temporary HOME, keeps a key it does not know, and an unreadable one reads as auto
test('#1645 the status line setting round-trips; an unreadable file is auto', () => {
  const dir = home();
  try {
    assert.deepEqual(readUi(dir), { status_line: 'auto', notifications: 'important' }, 'no file');
    const file = path.join(dir, STATE_HOME, FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ toasts: 'loud', notifications: 'all', status_line: 'off' }));
    assert.deepEqual(writeUi({ status_line: 'always' }, dir), { status_line: 'always', notifications: 'all' });
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { toasts: 'loud', notifications: 'all', status_line: 'always' });
    assert.deepEqual(fs.readdirSync(path.dirname(file)), [FILE], 'no half-written file left beside it');
    for (const broken of ['{', '[]', 'null', '{"status_line":"sometimes","notifications":"loud"}', '{"status_line":3,"notifications":true}']) {
      fs.writeFileSync(file, broken);
      assert.deepEqual(readUi(dir), { status_line: 'auto', notifications: 'important' }, broken);
    }
    assert.throws(() => writeUi({ notifications: 'loud' }, dir), /important, all, off/);
    assert.throws(() => writeUi({ status_line: 'sometimes' }, dir), /auto, always, off/);
    assert.deepEqual(HOMES, { STATE_HOME, LEGACY_HOME, LEGACY_MARKS: [...LEGACY_MARKS] }, "#766: the copies of lib/settings.mjs's names");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: #1645 the CLI sets and prints the setting under the HOME it is given, and refuses a value it does not know
test('#1645 ui-settings.mjs --status-line sets the machine\'s setting', () => {
  const dir = home();
  try {
    const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, HOME: dir } });
    assert.equal(run().stdout, 'status line: auto\nnotifications: important\n');
    assert.equal(run('--status-line', 'off').stdout, 'status line: off\nnotifications: important\n');
    assert.equal(readUi(dir).status_line, 'off');
    assert.deepEqual(JSON.parse(run('--notifications', 'off', '--json').stdout), { status_line: 'off', notifications: 'off' }, '#1651');
    const usage = 'usage: node ui-settings.mjs [--status-line auto|always|off] [--notifications important|all|off] [--json]\n';
    for (const bad of [['--status-line', 'loud'], ['--notifications', 'loud'], ['--notifications'], ['--status-line', 'off', '--status-line', 'on']]) assert.deepEqual([run(...bad).status, run(...bad).stderr], [64, usage], bad.join(' '));
    assert.equal(readUi(dir).notifications, 'off', 'a refused change writes nothing');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
