import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { OWN_STATE } from '../../lib/files.mjs';
import { changeState, main, readState, STATE_DB, stateDbFile, writeState } from '../../lib/state-db.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-220-'));
const WRITER = 'state-db.test.mjs';

test('#220 state.db is the state root\'s; writeState then readState round trips, and no row reads as undefined', () => {
  const home = tmpHome();
  try {
    const file = stateDbFile(home);
    assert.equal(file, path.join(home, '.rational-trains', STATE_DB));
    assert.equal(readState('nothing', { file }), undefined);
    const value = { accounts: { '/x': { read_at: 1.5, five_hour: { left: 14.96 } } }, list: [1, 'two', null] };
    writeState('kept', value, { file, writer: WRITER });
    assert.deepEqual(readState('kept', { file }), value);
    assert.throws(() => writeState('kept', 1, { file, writer: '' }), /no writer/);
    assert.deepEqual(changeState('kept', () => undefined, { file, writer: WRITER }), value, 'undefined writes nothing');
    assert.throws(() => changeState('kept', () => { throw new Error('half'); }, { file, writer: WRITER }), /half/);
    assert.deepEqual(readState('kept', { file }), value, 'a change that throws is rolled back');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

const INCREMENT = `
import { changeState } from './lib/state-db.mjs';
for (let i = 0; i < 200; i++) changeState('counter', (n) => (n ?? 0) + 1, { file: process.argv[1], writer: 'child ' + process.pid });
`;

/** @param {string} file */
const incrementer = (file) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', INCREMENT, file], { cwd: systemRoot(), stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (b) => (err += b));
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve(code) : reject(new Error(`exit ${code}: ${err}`))));
  });

// protects: two writers of one name queue on SQLite's lock, so no read-modify-write loses the other's change
test('#220 two processes each changeState-increment one counter 200 times: 400', async () => {
  const home = tmpHome();
  try {
    const file = stateDbFile(home);
    await Promise.all([incrementer(file), incrementer(file)]);
    assert.equal(readState('counter', { file }), 400);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('#220 --list prints each name, when and by whom, and its size, never a value', () => {
  const home = tmpHome();
  try {
    const file = stateDbFile(home);
    const said = [];
    assert.equal(main(['--list'], { file, out: (l) => said.push(l) }), 0);
    assert.match(said[0], /^no .*state\.db: nothing is kept in it yet$/);
    assert.equal(fs.existsSync(file), false, 'listing makes no state.db');
    writeState('usage-cache', { secretish: 'VALUE-220' }, { file, writer: 'train/usage.mjs' });
    said.length = 0;
    assert.equal(main(['--list'], { file, out: (l) => said.push(l) }), 0);
    assert.equal(said.length, 2);
    assert.match(said[1], /^usage-cache {2}\d{4}-\d\d-\d\dT[\d:.]+Z {2}train\/usage\.mjs {2}25 bytes$/);
    assert.ok(!said.join('\n').includes('VALUE-220'), 'no value');
    fs.writeFileSync(path.join(home, 'broken.db'), 'not a database, not at all, not even a header');
    const err = [];
    assert.equal(main(['--list'], { file: path.join(home, 'broken.db'), out: () => {}, err: (l) => err.push(l) }), 1);
    assert.match(err[0], /could not be read/);
    assert.equal(main([], { file, err: () => {} }), 64);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('#220 --move-state carries state.db and leases.db with their -wal and -shm', () => {
  for (const name of ['state.db', 'state.db-wal', 'state.db-shm', 'leases.db', 'leases.db-wal', 'leases.db-shm', 'journal.db']) assert.match(name, OWN_STATE);
  for (const name of ['state.db-journal', 'state.dbx', 'xstate.db']) assert.doesNotMatch(name, OWN_STATE);
});
