import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openDatabase } from '../../lib/sqlite.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { query, readyJournal } from '../../quality/sqlite-journal.mjs';
import { evidenceOf } from '../lib/report-evidence.mjs';
import { evidenceRefusal } from '../../train/queue-evidence.mjs';

const PR = 77;
const T = (hm) => `2026-11-24T${hm}:00Z`;
const ON = { RT_QUALITY_OFF: '' };

/** base: `ui` names app/src/; c1 a UI change, c2 a library one, c3 the UI again, c4 a UI file moved out; drop: c1 with the class emptied; accent: a non-ASCII UI file. */
function repo() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-evidence-'));
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
    fs.writeFileSync(path.join(cwd, rel), text);
  };
  const commit = () => (git(['add', '-A']), git(['commit', '-q', '-m', 'x']), git(['rev-parse', 'HEAD']).trim());
  git(['init', '-q']);
  write('.rational/paths.json', JSON.stringify({ ui: ['^app/src/'] }));
  write('lib/x.mjs', 'export const x = 1;\n');
  write('app/src/Help.tsx', 'export const Help = 1;\n');
  const base = commit();
  write('app/src/Inbox.tsx', 'export const Inbox = 1;\n');
  const c1 = commit();
  write('lib/x.mjs', 'export const x = 2;\n');
  const c2 = commit();
  write('app/src/Inbox.tsx', 'export const Inbox = 2;\n');
  const c3 = commit();
  git(['mv', 'app/src/Help.tsx', 'lib/Help.tsx']);
  const c4 = commit();
  git(['checkout', '-q', c1]);
  write('.rational/paths.json', JSON.stringify({ ui: [] }));
  const drop = commit();
  write('lib/x.mjs', 'export const x = 3;\n');
  git(['rm', '-q', '.rational/paths.json']);
  const bare = commit();
  git(['checkout', '-q', base]);
  write('app/src/écran.tsx', 'export const Ecran = 1;\n');
  const accent = commit();
  return { cwd, git, base, c1, c2, c3, c4, drop, bare, accent, done: () => fs.rmSync(cwd, { recursive: true, force: true }) };
}

const finding = (head, o) => ({ pr: PR, head, recorded_at: T('10:00'), source: 'car-report', kind: 'kept', reviewer: 'sonnet', severity: 'P1', title: 't', ...o });
const proof = (head, o = {}) => ({ pr: PR, head, sha256: 'a'.repeat(64), recorded_at: T('10:20'), kind: 'screenshot', caption: 'the strip', source: 'car-proof', ...o });
const flows = (commit, passed = 3) => ({ run_id: `e2e-${commit}-${passed}`, recorded_at: T('10:10'), started_at: T('10:00'), commit, verdict: passed === 3 ? 'PASSED' : 'FAILED', flows: 3, flows_passed: passed });

/** The gate over a journal of `rows`, through the report's own reader (#1507), at `head`. */
async function gate(r, { head, base = r.base, rows = {}, rounds = [], changed = ['lib/x.mjs'], env = ON, queryImpl = null, log = () => {} }) {
  const db = fixtureJournal({ rows });
  try {
    const read = (at, o) => evidenceOf(at, { ...o, queryImpl: queryImpl ?? (async (sql) => db.query(sql)), token: () => 't' });
    return await evidenceRefusal({ pr: PR, head, base, changed, rounds, git: r.git, read, env, log });
  } finally {
    db.close();
  }
}

// protects: a finding with no outcome, or one the report counted that the journal never got, letting the car merge
test('#1508 every finding has its outcome, and the journal holds every finding the rounds file counted', async () => {
  const r = repo();
  try {
    const rounds = [
      { head: r.c1, findings: [{ id: 'S1', verdict: 'real' }, { id: 'C1', verdict: 'false' }], lateFindings: [{ id: 'G1', verdict: 'false' }] },
      { head: r.c2, findings: [{ id: 'S1', verdict: 'false' }] },
    ];
    const rows = [
      finding(r.c1, { finding_id: 'S1', round: 1, verdict: 'real', note: 'fixed in 1234567' }),
      finding(r.c1, { finding_id: 'C1', round: 1, reviewer: 'codex', verdict: 'false', note: 'the caller checks it' }),
      finding(r.c1, { finding_id: 'R1G1', round: 1, reviewer: 'gemini', verdict: 'false', note: 'not reached' }),
      finding(r.c2, { finding_id: 'S1', round: 2, verdict: 'false', note: 'read again' }),
    ];
    const at = (findings, list = rounds) => gate(r, { head: r.c2, base: r.c1, rows: { findings }, rounds: list });
    assert.equal(await at(rows), null);
    assert.match(await at(rows.map((f, i) => (i === 3 ? { ...f, verdict: 'pending', note: null } : f)), [rounds[0], { head: r.c2, findings: [{ id: 'S1', verdict: 'pending' }] }]), /^R2S1 waits for its verdict in the journal: have it verified \(verify-findings\.mjs --pr 77 --post\)/);
    assert.equal(await at(rows.map((f, i) => (i === 0 ? { ...f, note: '' } : f))), 'R1S1 is real and names no outcome: give it, `--verdict R1S1=real:fixed in <sha>`, and post the car report again');
    const repost = 'post the car report again (car-report.mjs --pr 77 --post), which writes the rows again';
    assert.equal(await at(rows.slice(0, 3)), `the journal lacks R2S1 (its write failed or has not landed): ${repost}`);
    assert.equal(await at(rows.filter((f) => f.finding_id !== 'R1G1')), `the journal lacks R1G1 (its write failed or has not landed): ${repost}`);
    assert.match(await at([{ ...rows[0], verdict: 'pending', note: null }, ...rows.slice(1)]), /^the journal lacks R1S1 /, 'an older verdict is no row of this one');
  } finally {
    r.done();
  }
});

// protects: a row no round counts (a same-head retry's dropped id, an on-time G1 a late rerun replaced) holding the car for good
test('#1671 only the findings the rounds file counts hold the car: pending or real with no outcome', async () => {
  const r = repo();
  try {
    const rounds = [{ head: r.c1, findings: [{ id: 'S1', verdict: 'real' }], lateFindings: [{ id: 'G1', verdict: 'false' }] }];
    const rows = [
      finding(r.c1, { finding_id: 'S1', round: 1, verdict: 'real', note: 'fixed in 1234567' }),
      finding(r.c1, { finding_id: 'S2', round: 1, verdict: 'pending', note: null }),
      finding(r.c1, { finding_id: 'S3', round: 1, verdict: 'real', note: '' }),
      finding(r.c1, { finding_id: 'G1', round: 1, reviewer: 'gemini', verdict: 'pending', note: null }),
      finding(r.c1, { finding_id: 'R1G1', round: 1, reviewer: 'gemini', verdict: 'false', note: 'not reached' }),
    ];
    const at = (findings, list = rounds) => gate(r, { head: r.c2, base: r.c1, rows: { findings }, rounds: list });
    assert.equal(await at(rows), null, 'S2 dropped by a same-head retry, S3 stale, G1 replaced by R1G1');
    const counted = [{ ...rounds[0], findings: [{ id: 'S1', verdict: 'real' }, { id: 'S2', verdict: 'pending' }] }];
    assert.match(await at(rows, counted), /^R1S2 waits for its verdict in the journal/);
    const silent = [{ ...rounds[0], findings: [{ id: 'S1', verdict: 'real' }, { id: 'S3', verdict: 'real' }] }];
    assert.match(await at(rows, silent), /^R1S3 is real and names no outcome/);
  } finally {
    r.done();
  }
});

// protects: a car that changes a screen merging with nothing that shows it works, or one held when an earlier proof still holds
test('#1508 a UI car needs a proof on its head, or on an earlier head with no UI change since', async () => {
  const r = repo();
  try {
    const ui = { changed: ['app/src/Inbox.tsx', 'lib/x.mjs'] };
    const held = new RegExp(`^PR #77 changes the product's UI \\(\`app/src/Inbox\\.tsx\`\\) and has no proof on ${r.c3.slice(0, 7)} or after its last UI change: record one \\(node \\S*ci/car-proof\\.mjs --pr 77 --file <screenshot> --caption "…"\\), or run its flows$`);
    assert.match(await gate(r, { ...ui, head: r.c3 }), held);
    assert.equal(await gate(r, { ...ui, head: r.c3, rows: { car_proofs: [proof(r.c3)] } }), null);
    assert.equal(await gate(r, { ...ui, head: r.c3, rows: { e2e_runs: [flows(r.c3.slice(0, 8))] } }), null);
    assert.match(await gate(r, { ...ui, head: r.c3, rows: { e2e_runs: [flows(r.c3.slice(0, 8), 2)] } }), held, 'a flow failed');
    assert.match(await gate(r, { ...ui, head: r.c3, rows: { car_proofs: [proof(r.c3, { pr: 78 }), proof(r.c3, { repo: 'someone/else' })] } }), held, "another PR's or repository's proof");
    assert.equal(await gate(r, { ...ui, head: r.c2, rows: { car_proofs: [proof(r.c1)] } }), null, 'an earlier screenshot, only a library file since');
    assert.equal(await gate(r, { ...ui, head: r.c2, rows: { e2e_runs: [flows(r.c1.slice(0, 8))] } }), null, 'an earlier passing flow run, only a library file since');
    assert.match(await gate(r, { ...ui, head: r.c3, rows: { car_proofs: [proof(r.c1)], e2e_runs: [flows(r.c2.slice(0, 8), 2)] } }), held, 'the UI changed after the proof');
    assert.match(await gate(r, { ...ui, head: r.c4, rows: { car_proofs: [proof(r.c3)] } }), /^PR #77 changes the product's UI \(`app\/src\/Inbox\.tsx`, `app\/src\/Help\.tsx`\) and has no proof on /, 'a UI file moved out of the class since the proof');
    assert.match(await gate(r, { head: r.accent, changed: ['"app/src/\\303\\251cran.tsx"'] }), /^PR #77 changes the product's UI \(`app\/src\/écran\.tsx`\)/, "the queue's quoted name, and git's own");
  } finally {
    r.done();
  }
});

// protects: a branch dropping its own file from the class to merge with no proof, or a product with no class asked for one
test('#1508 the class is read at the merge base; a product without one is asked no proof', async () => {
  const r = repo();
  try {
    assert.match(await gate(r, { head: r.drop, changed: ['.rational/paths.json', 'app/src/Inbox.tsx'] }), /^PR #77 changes the product's UI \(`app\/src\/Inbox\.tsx`\)/);
    const histories = [];
    const none = { ...r, base: r.bare };
    const db = fixtureJournal();
    try {
      const read = (at, o) => (histories.push(o.history), evidenceOf(at, { ...o, queryImpl: async (sql) => db.query(sql), token: () => 't' }));
      assert.equal(await evidenceRefusal({ pr: PR, head: r.bare, base: none.base, changed: ['app/src/Inbox.tsx'], git: r.git, read, env: ON }), null);
      assert.equal(await evidenceRefusal({ pr: PR, head: r.c2, base: r.c1, changed: ['lib/x.mjs'], git: r.git, read, env: ON }), null);
    } finally {
      db.close();
    }
    assert.deepEqual(histories, [undefined, undefined], 'no history read where no proof is asked');
  } finally {
    r.done();
  }
});

// protects: an unreadable journal, or one without car_proofs, read as a pass, or the switch that writes no row holding every car
test('#1508 an unreadable journal holds the car; a store without car_proofs names its install; RT_QUALITY_OFF=1 is off', async () => {
  const r = repo();
  try {
    const down = async () => Promise.reject(new Error('connection reset'));
    assert.equal(await gate(r, { head: r.c2, queryImpl: down }), 'the journal could not be read (connection reset): the evidence is not known, so the car waits');
    const noProofs = (db) => async (sql) => (sql.includes('car_proofs') ? Promise.reject(new Error('Not found: Table p:d.car_proofs_latest')) : db.query(sql));
    const fixture = fixtureJournal();
    try {
      const read = (at, o) => evidenceOf(at, { ...o, queryImpl: noProofs(fixture), token: () => 't' });
      assert.match(await evidenceRefusal({ pr: PR, head: r.c2, base: r.base, git: r.git, read, env: ON }), /^the journal's write store has no readable car_proofs_latest \(Not found: Table p:d\.car_proofs_latest\): the evidence check needs it; install it \(node \S*quality\/journal-install\.mjs --tables, then --views car_proofs_latest\), then run the queue again$/);
    } finally {
      fixture.close();
    }
    const said = [];
    assert.equal(await evidenceRefusal({ pr: PR, head: r.c3, base: r.base, changed: ['app/src/Inbox.tsx'], git: () => assert.fail('git'), read: () => assert.fail('read'), env: { RT_QUALITY_OFF: '1' }, log: (l) => said.push(l) }), null);
    assert.deepEqual(said, ["== the journal's evidence check is off: RT_QUALITY_OFF=1 writes no row, so none is read (#1508)"]);
    assert.match(await evidenceRefusal({ pr: PR, head: r.c3, base: r.base, git: () => { throw new Error('git is gone'); }, read: () => assert.fail('read'), env: ON }), /^the evidence could not be checked \(git is gone\): the evidence is not known, so the car waits$/);
  } finally {
    r.done();
  }
});

// protects: the gate's first run on a store the deployment's update has not brought up yet passing, or failing for good
test('#1508 the transition: the earlier schema holds, the install, then the same car passes', async () => {
  const r = repo();
  const db = readyJournal(openDatabase(':memory:'));
  try {
    db.exec('DROP VIEW car_proofs_latest; DROP TABLE car_proofs');
    const read = (at, o) => evidenceOf(at, { ...o, queryImpl: async (sql) => query(sql, { db }), token: () => 't' });
    const run = () => evidenceRefusal({ pr: PR, head: r.c2, base: r.c1, git: r.git, read, env: ON });
    assert.match(await run(), /^the journal's write store has no readable car_proofs_latest \([^]*no such table: car_proofs_latest[^]*\): the evidence check needs it; install it \(node \S*quality\/journal-install\.mjs --tables, then --views car_proofs_latest\)/);
    readyJournal(db);
    assert.equal(await run(), null);
  } finally {
    db.close();
    r.done();
  }
});

// protects: the gate reading the PR's text on GitHub, which an edit there could change
test('#1508 no GitHub text is read: a gh that fails on any call changes nothing', async () => {
  const r = repo();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'no-gh-'));
  const called = path.join(bin, 'called');
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$@" >> ${called}\nexit 1\n`, { mode: 0o755 });
  const before = process.env.PATH;
  try {
    const cases = async () => [await gate(r, { head: r.c3, changed: ['app/src/Inbox.tsx'] }), await gate(r, { head: r.c3, changed: ['app/src/Inbox.tsx'], rows: { car_proofs: [proof(r.c3)] } })];
    const free = await cases();
    process.env.PATH = `${bin}${path.delimiter}${before}`;
    assert.deepEqual(await cases(), free);
    assert.match(String(free[0]), /^PR #77 changes/);
    assert.equal(free[1], null);
    assert.ok(!fs.existsSync(called), 'gh was never called');
  } finally {
    process.env.PATH = before;
    fs.rmSync(bin, { recursive: true, force: true });
    r.done();
  }
});
