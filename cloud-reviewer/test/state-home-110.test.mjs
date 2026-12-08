import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { LEGACY_MARKS, main, moveState, stateDir, stateRoot } from '../../lib/files.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import * as watchdog from '../../train/watchdog.mjs';
import { NO_LINE, writeVersion } from '../../train/versions.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { OLD_MACHINE_NAMES } from '../../lib/settings.mjs';

const NO_CRON = { crontab: '' };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-110-'));
const put = (file, text = '') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const olderMachine = () => {
  const home = tmp();
  const g = path.join(home, '.gstack');
  put(path.join(g, 'release.lock'));
  put(path.join(g, 'heartbeat-708.json'), '{"train":708}');
  put(path.join(g, 'usage-cache.json'), '{}');
  put(path.join(g, 'gate-waits', '12.json'), '{}');
  put(path.join(g, 'deployments', 'acme', 'heartbeat-12.json'), '{"train":12}');
  put(path.join(g, 'config.yaml'), 'gstack: own');
  return { home, g, own: path.join(home, '.rational-trains') };
};

test('the state root: the own folder on a new machine, ~/.gstack while an older system holds it there', () => {
  const fresh = tmp();
  assert.equal(stateRoot(fresh), path.join(fresh, '.rational-trains'));
  assert.equal(stateDir(fresh, 'acme'), path.join(fresh, '.rational-trains', 'deployments', 'acme'));
  put(path.join(fresh, '.gstack', 'config.yaml'));
  assert.equal(stateRoot(fresh), path.join(fresh, '.rational-trains'), "gstack's own folder alone is no older system");
  const { home, g } = olderMachine();
  assert.equal(stateRoot(home), g);
  assert.equal(stateDir(home, 'acme'), path.join(g, 'deployments', 'acme'));
  for (const mark of ['dispatch-tick.lock', 'deployments/acme/heartbeat-1.json']) {
    const ticked = tmp();
    put(path.join(ticked, '.gstack', mark));
    assert.equal(stateRoot(ticked), path.join(ticked, '.gstack'), `no release yet, ${mark}: still the older system's`);
  }
});

test('a machine that never released moves too, its lock made first', () => {
  const home = tmp();
  put(path.join(home, '.gstack', 'dispatch-tick.lock'));
  put(path.join(home, '.gstack', 'heartbeat-9.json'), '{}');
  assert.deepEqual(moveState(home, NO_CRON), ['dispatch-tick.lock', 'heartbeat-9.json', 'release.lock']);
  assert.equal(stateRoot(home), path.join(home, '.rational-trains'));
  assert.equal(fs.statSync(path.join(home, '.gstack', 'release.lock')).ino, fs.statSync(path.join(home, '.rational-trains', 'release.lock')).ino);
});

test('the move: the system names only, a link at each, the lock one file, and nothing the second time', () => {
  const { home, g, own } = olderMachine();
  const inode = fs.statSync(path.join(g, 'release.lock')).ino;
  assert.deepEqual(moveState(home, NO_CRON), ['deployments', 'dispatch-tick.lock', 'gate-waits', 'heartbeat-708.json', 'usage-cache.json', 'release.lock']);
  assert.equal(stateRoot(home), own);
  assert.equal(fs.readFileSync(path.join(own, 'heartbeat-708.json'), 'utf8'), '{"train":708}');
  assert.ok(fs.lstatSync(path.join(g, 'heartbeat-708.json')).isSymbolicLink());
  assert.equal(fs.readFileSync(path.join(g, 'config.yaml'), 'utf8'), 'gstack: own', "gstack's own file stays");
  assert.equal(fs.existsSync(path.join(own, 'config.yaml')), false);
  put(path.join(g, 'deployments', 'acme', 'heartbeat-13.json'), 'older');
  assert.equal(fs.readFileSync(path.join(own, 'deployments', 'acme', 'heartbeat-13.json'), 'utf8'), 'older', "an older checkout's write lands in the new folder");
  for (const lock of [path.join(g, 'release.lock'), path.join(own, 'release.lock')]) assert.equal(fs.statSync(lock).ino, inode, lock);
  assert.ok(fs.lstatSync(path.join(own, 'release.lock')).isFile());
  assert.deepEqual(moveState(home, NO_CRON), []);
  assert.deepEqual(moveState(tmp(), NO_CRON), [], 'a machine that never ran an older system');
});

test('the move carries the SQLite journal and its -wal, and the database opens in the new root with its rows', () => {
  const { home, g, own } = olderMachine();
  const killed = spawnSync(process.execPath, ['--input-type=module', '-e', `import { openDatabase } from './lib/sqlite.mjs'; import { ensureTables } from './quality/sqlite-schema.mjs';
    const db = openDatabase(process.argv[1]); ensureTables(db); db.prepare("INSERT INTO cars (pr, recorded_at, source) VALUES (214, 1, 'sync')").run(); process.kill(process.pid, 'SIGKILL');`, path.join(g, 'journal.db')], { cwd: systemRoot(), encoding: 'utf8' });
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  assert.ok(fs.statSync(path.join(g, 'journal.db-wal')).size > 0, 'the rows are in the -wal, not yet in journal.db');
  const moved = moveState(home, NO_CRON);
  for (const name of ['journal.db', 'journal.db-shm', 'journal.db-wal']) {
    assert.ok(moved.includes(name), name);
    assert.ok(fs.lstatSync(path.join(own, name)).isFile(), name);
  }
  assert.deepEqual(openDatabase(path.join(own, 'journal.db')).prepare('SELECT pr FROM cars').all().map((r) => r.pr), [214]);
});

test('the move refuses a running train and a second lock, and moves nothing then', () => {
  const running = olderMachine();
  put(path.join(running.g, 'dispatch-lock.json'), '{"train":708}');
  assert.throws(() => moveState(running.home, NO_CRON), /a train is running .*\.gstack\/dispatch-lock\.json/);
  const named = olderMachine();
  put(path.join(named.g, 'deployments', 'acme', 'dispatch-lock.json'), '{"train":12}');
  assert.throws(() => moveState(named.home, NO_CRON), /a train is running .*acme\/dispatch-lock\.json/);
  for (const m of [running, named]) assert.equal(fs.existsSync(m.own), false);

  const two = olderMachine();
  put(path.join(two.own, 'release.lock'));
  assert.throws(() => moveState(two.home, NO_CRON), /two release locks/);
  assert.ok(fs.lstatSync(path.join(two.g, 'release.lock')).isFile(), 'the old lock stays a file: the root stays the old one');
  assert.ok(fs.lstatSync(path.join(two.g, 'heartbeat-708.json')).isFile());
  assert.equal(stateRoot(two.home), two.g);
});

test('a running release stops the move; an older release after it takes the one lock both names reach', { skip: spawnSync('flock', ['-V']).error ? 'no flock here' : false }, async () => {
  const { home, g, own } = olderMachine();
  const free = (lock) => spawnSync('flock', ['-n', lock, 'true']).status === 0;
  const hold = async (lock) => {
    const holder = spawn('flock', [lock, 'sleep', '20'], { stdio: 'ignore', detached: true });
    for (let i = 0; i < 100 && free(lock); i++) await new Promise((r) => setTimeout(r, 50));
    return holder;
  };
  const before = await hold(path.join(g, 'release.lock'));
  try {
    assert.throws(() => moveState(home, NO_CRON), /a release holds/);
  } finally {
    process.kill(-(/** @type {number} */ (before.pid)), 'SIGKILL');
  }
  for (let i = 0; i < 100 && !free(path.join(g, 'release.lock')); i++) await new Promise((r) => setTimeout(r, 50));
  moveState(home, NO_CRON);
  const older = await hold(path.join(g, 'release.lock'));
  try {
    assert.equal(free(path.join(own, 'release.lock')), false, 'the new name is held');
  } finally {
    process.kill(-(/** @type {number} */ (older.pid)), 'SIGKILL');
  }
});

test("#163: a dispatcher's tick holding its lock, the first's or a named deployment's, stops the move", { skip: spawnSync('flock', ['-V']).error ? 'no flock here' : false }, async () => {
  for (const at of ['', 'deployments/acme']) {
    const { home, g, own } = olderMachine();
    const tick = path.join(g, at, 'dispatch-tick.lock');
    put(tick);
    const holder = spawn('flock', [tick, 'sleep', '20'], { stdio: 'ignore', detached: true });
    for (let i = 0; i < 100 && spawnSync('flock', ['-n', tick, 'true']).status === 0; i++) await new Promise((r) => setTimeout(r, 50));
    try {
      assert.throws(() => moveState(home, NO_CRON), (error) => error.message === `a dispatcher's tick holds ${tick}: move the state when it ends`);
    } finally {
      process.kill(-(/** @type {number} */ (holder.pid)), 'SIGKILL');
    }
    assert.equal(fs.existsSync(own), false, at || 'the first');
    if (at) assert.equal(spawnSync('flock', ['-n', path.join(g, 'dispatch-tick.lock'), 'true']).status, 0, "the first's tick lock, taken before, is let go");
  }
});

test("#163: during the move a file's old name always reaches it, and a folder's gap reads the new root", (t) => {
  const { home, g, own } = olderMachine();
  put(path.join(g, 'dispatch-tick.lock'));
  const gaps = [];
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (a, b) => {
    rename(a, b);
    for (const name of ['dispatch-tick.lock', 'heartbeat-708.json', 'usage-cache.json', 'release.lock']) if (!fs.existsSync(path.join(g, name))) gaps.push(`${name} missing after ${path.basename(String(a))}`);
    if (!fs.existsSync(path.join(g, 'deployments')) && stateRoot(home) !== own) gaps.push('deployments/ missing while the root is the old one');
  });
  moveState(home, NO_CRON);
  assert.deepEqual(gaps, []);
  assert.equal(stateRoot(home), own);
});

test('#163: an installed dispatcher or watchdog older than the move stops it, named; current ones and a commented-out line do not', () => {
  const { home, own } = olderMachine();
  const older = path.join(home, "it's 100%", OLD_MACHINE_NAMES.dispatcher, 'rational-trains/train/dispatch.sh');
  const current = path.join(home, `${OLD_MACHINE_NAMES.dispatcher}-acme/train/dispatch.sh`);
  const gone = path.join(home, 'gone/train/dispatch.sh');
  put(older, 'local state="$HOME/.gstack"\n');
  put(current, 'local root="$HOME/.rational-trains"\n');
  put(path.join(home, `.local/lib/${OLD_MACHINE_NAMES.dir}/watchdog.mjs`), "path.join(os.homedir(), '.rational-trains')\n");
  put(path.join(home, `.local/lib/${OLD_MACHINE_NAMES.dir}/acme/watchdog.mjs`), "path.join(os.homedir(), '.gstack')\n");
  const line = (sh, tag) => `4-59/20 * * * * ${sh} --tick >> /l 2>&1  # #706 train dispatcher${tag}`.replace(/%/g, '\\%');
  const crontab = [line(`'${older.replace("'", "'\\''")}'`, ''), line(current, ', deployment acme'), `# ${line(gone, '')}`, '*/2 * * * * /x/reaper.py  # #611 browser reaper'].join('\n');
  assert.throws(() => moveState(home, { crontab }), (error) => {
    assert.match(error.message, /^older than the move, its writes would split the state: /);
    assert.ok(error.message.includes(`${older}, ${path.join(home, `.local/lib/${OLD_MACHINE_NAMES.dir}/acme/watchdog.mjs`)};`), error.message);
    assert.ok(!error.message.includes(current) && !error.message.includes('gone'), error.message);
    return true;
  });
  assert.equal(fs.existsSync(own), false);
  put(older, 'local root="$HOME/.rational-trains"\n');
  put(path.join(home, `.local/lib/${OLD_MACHINE_NAMES.dir}/acme/watchdog.mjs`), "'.rational-trains'\n");
  assert.ok(moveState(home, { crontab }).includes('release.lock'));
});

test('--move-state says what moved, or where the state is', () => {
  const { home, own } = olderMachine();
  const said = [];
  const log = console.log;
  console.log = (line) => said.push(line);
  try {
    assert.equal(main(['--move-state'], home, NO_CRON), 0);
    assert.equal(main(['--move-state'], home, NO_CRON), 0);
  } finally {
    console.log = log;
  }
  assert.match(said[0], /^moved to .*\.rational-trains, a link left at each old name: deployments, dispatch-tick\.lock, gate-waits, heartbeat-708\.json, usage-cache\.json, release\.lock$/);
  assert.equal(said[1], `nothing to move: the state is in ${own}`);
});

test("the watchdog's and the shell scripts' copies of the root agree with lib/files.mjs", () => {
  const home = process.env.HOME;
  const { home: older } = olderMachine();
  try {
    for (const h of [tmp(), older]) {
      process.env.HOME = h;
      assert.equal(watchdog.stateDir(), stateDir(h, null));
      assert.equal(watchdog.stateDir('acme'), stateDir(h, 'acme'));
    }
  } finally {
    process.env.HOME = home;
  }
  for (const file of ['train/dispatch.sh', 'train/watch/train-watch']) {
    const text = fs.readFileSync(path.join(systemRoot(), file), 'utf8');
    assert.match(text, new RegExp(`for (mark|MARK) in ${LEGACY_MARKS.join(' ')}; do`), file);
    assert.match(text, /if \[ -e "\$HOME\/\.gstack\/\$(mark|MARK)" \] && \[ ! -L "\$HOME\/\.gstack\/\$(mark|MARK)" \]; then/, file);
  }
});

test('versions.mjs write: the version file and its manifest, no gstack binary', () => {
  const root = tmp();
  put(path.join(root, 'VERSION'), '0.5.40.0\n');
  put(path.join(root, 'app', 'package.json'), '{\n  "name": "app",\n  "version": "0.5.40"\n}\n');
  const release = { version: 'VERSION', manifest: 'app/package.json' };
  assert.deepEqual(writeVersion('0.5.41.0', { line: [0, 5], release, root }), ['VERSION', 'app/package.json']);
  assert.equal(fs.readFileSync(path.join(root, 'VERSION'), 'utf8'), '0.5.41.0\n');
  assert.equal(fs.readFileSync(path.join(root, 'app', 'package.json'), 'utf8'), '{\n  "name": "app",\n  "version": "0.5.41"\n}\n', 'the manifest carries three parts');
  writeVersion('0.7.8', { line: NO_LINE, release: { version: 'VERSION', manifest: null }, root });
  assert.equal(fs.readFileSync(path.join(root, 'VERSION'), 'utf8'), '0.7.8\n');
  assert.throws(() => writeVersion('0.5.x', { line: [0, 5], release, root }), /not a version/);
  assert.throws(() => writeVersion('0.5.40.2', { line: [0, 5], release: { version: null, manifest: null }, root }), /version file/);
});

test('the standing texts name no gstack skill or binary as the way, nor its folder', () => {
  const under = (root, dir) => fs.readdirSync(path.join(root, dir), { recursive: true, encoding: 'utf8' }).map((f) => path.join(root, dir, f));
  const templates = ['autopilot-train.md', 'ambulance-train.md', 'train-close-out.md'].map((f) => path.join(productRoot(), '.github', 'ISSUE_TEMPLATE', f));
  const files = [...['instructions', 'skills', 'prompts'].flatMap((dir) => under(systemRoot(), dir)), ...under(productRoot(), '.claude/skills'), ...templates].filter((f) => fs.statSync(f).isFile());
  assert.ok(files.length > 20, `the texts are read (${files.length})`);
  const hits = files.filter((f) => /(^|[\s(`'"])\/(ship|land-and-deploy)\b|gstack-(evidence|version-bump)|~\/\.gstack\//m.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(hits, []);
});
