import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { carProof, MAX_BYTES, typeOf } from '../car-proof.mjs';
import { upload } from '../upload-report.mjs';
import { stateDir } from '../../lib/files.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { ID_OF } from '../../quality/journal.mjs';
import { registerBigQueryFunctions } from '../../quality/sqlite-functions.mjs';
import { journalFile } from '../../quality/sqlite-schema.mjs';

const TOOL = fileURLToPath(new URL('../car-proof.mjs', import.meta.url));
const HEAD = 'abc1234def5678abc1234def5678abc1234def56';
const BRANCH = 'feat/1507-car-evidence';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('IHDR a made-up picture')]);
const SHA = crypto.createHash('sha256').update(PNG).digest('hex');
const AT = new Date('2026-11-23T10:00:00Z');

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `car-proof-${name}-`));
const shot = (bytes = PNG) => {
  const file = path.join(tmp('file'), 'shot.png');
  fs.writeFileSync(file, bytes);
  return file;
};
/** A worktree at `head` on BRANCH, whose pushed head is `pushed`. */
const gitAt = ({ head = HEAD, pushed = HEAD, dirty = '' } = {}) => (args) =>
  ({ 'rev-parse HEAD': head, 'rev-parse --abbrev-ref HEAD': BRANCH, [`rev-parse --verify --quiet refs/remotes/origin/${BRANCH}`]: pushed, 'status --porcelain --untracked-files=no': dirty })[args.join(' ')];
const journal = () => {
  const rows = [];
  return { rows, write: async (tables) => (rows.push(...tables.car_proofs), { ok: true, written: { car_proofs: tables.car_proofs.length } }) };
};
const base = (j, o = {}) => ({ git: gitAt(), write: j.write, now: () => AT, ...o });
const refused = (re) => (error) => error.refused === true && re.test(error.message);

// protects: a proof stored anywhere but evidence/proofs/<pr>/<head>/<sha256>, or a bucket upload that asks the metadata server
test('#1507 a PNG goes to evidence/proofs/<pr>/<head>/<sha256>.png in the bucket with the caller token, and one row says where', async () => {
  const sent = [];
  const fetchImpl = async (url, init) => (sent.push({ url: String(url), auth: init?.headers?.Authorization, type: init?.headers?.['Content-Type'] }), new Response('{}'));
  const j = journal();
  const put = (dir, bucket, folders, o) => upload(dir, bucket, folders, { ...o, fetchImpl });
  const { row } = await carProof({ pr: 77, file: shot(), caption: '  the new\nInbox strip ' }, base(j, { store: 'stand-in-bucket', token: () => 'caller-token', put }));
  const object = `evidence/proofs/77/${HEAD}/${SHA}.png`;
  assert.deepEqual(sent, [{ url: `https://storage.googleapis.com/upload/storage/v1/b/stand-in-bucket/o?uploadType=media&name=${encodeURIComponent(object)}`, auth: 'Bearer caller-token', type: 'image/png' }]);
  assert.deepEqual(j.rows, [{ pr: 77, head: HEAD, sha256: SHA, recorded_at: AT.toISOString(), kind: 'screenshot', caption: 'the new Inbox strip', object, url: `https://storage.cloud.google.com/stand-in-bucket/${object}`, bytes: PNG.length, content_type: 'image/png', source: 'car-proof', car_issue: 1507 }]);
  assert.equal(row, j.rows[0]);
});

// protects: a proof landing outside its reports folder, under a prefix a retention rule deletes, or twice under two keys
test('#1507 under a local journal the same PNG is copied into the reports folder, and twice is the same object and key', async () => {
  const reports = tmp('reports');
  const j = journal();
  for (let i = 0; i < 2; i += 1) await carProof({ pr: 77, file: shot(), caption: 'the strip' }, base(j, { store: `folder:${reports}` }));
  const stored = path.join(reports, 'evidence', 'proofs', '77', HEAD, `${SHA}.png`);
  assert.deepEqual(fs.readFileSync(stored), PNG);
  assert.equal(j.rows[0].url, `file://${stored}`);
  assert.deepEqual([j.rows.length, j.rows[0].object, ID_OF.car_proofs(j.rows[0])], [2, j.rows[1].object, ID_OF.car_proofs(j.rows[1])]);
  assert.equal(ID_OF.car_proofs(j.rows[0]), `77:${HEAD}:${SHA}:the strip`);
  const lifecycle = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../reports-lifecycle.json', import.meta.url)), 'utf8'));
  const deleted = lifecycle.rule.flatMap((r) => r.condition.matchesPrefix ?? []);
  assert.deepEqual(deleted.filter((p) => j.rows[0].object.startsWith(p)), [], "the bucket's 30-day rule keeps the proof");
  const cleanup = fs.readFileSync(fileURLToPath(new URL('../local-run.sh', import.meta.url)), 'utf8');
  assert.match(cleanup, new RegExp(`-type d ! -name ${j.rows[0].object.split('/')[0]} -mtime`), "the local run's cleanup keeps the proof");
});

// protects: a proof of a commit the PR does not show, an unlisted type, or a file too big for the store
test('#1507 another type, a file over 20 MB, a head not pushed, or uncommitted changes are refused with why, nothing stored', async () => {
  const j = journal();
  const store = `folder:${tmp('none')}`;
  const put = async () => assert.fail('nothing is copied');
  const big = shot();
  fs.truncateSync(big, MAX_BYTES + 1);
  await assert.rejects(carProof({ pr: 77, file: shot(Buffer.from('GIF89a not listed')), caption: 'x' }, base(j, { store, put })), refused(/not a PNG, JPEG, WebP, MP4, WebM or PDF/));
  await assert.rejects(carProof({ pr: 77, file: big, caption: 'x' }, base(j, { store, put })), refused(/20\.0 MB, over the 20 MB/));
  await assert.rejects(carProof({ pr: 77, file: shot(), caption: 'x' }, base(j, { store, put, git: gitAt({ pushed: '1'.repeat(40) }) })), refused(/HEAD abc1234 is not feat\/1507-car-evidence's pushed head 1111111/));
  await assert.rejects(carProof({ pr: 77, file: shot(), caption: 'x' }, base(j, { store, put, git: gitAt({ pushed: '' }) })), refused(/has no pushed head here/));
  await assert.rejects(carProof({ pr: 77, file: shot(), caption: 'x' }, base(j, { store, put, git: gitAt({ dirty: ' M a.mjs' }) })), refused(/uncommitted changes/));
  await assert.rejects(carProof({ pr: 77, file: shot(), caption: '  ' }, base(j, { store, put })), refused(/--caption/));
  assert.deepEqual(j.rows, []);
  assert.deepEqual([typeOf(Buffer.from('%PDF-1.7'))?.kind, typeOf(Buffer.from('\x00\x00\x00\x18ftypisom', 'latin1'))?.kind, typeOf(Buffer.from('\x00\x00\x00\x18ftypheic', 'latin1'))], ['file', 'recording', null]);
});

// protects: a row that says a proof is stored when its copy failed, or a stored proof whose row failed reported as done
test('#1507 a failed copy writes no row; a failed row after the copy says so and is an error', async () => {
  const j = journal();
  const put = async () => {
    throw new Error('403 Forbidden');
  };
  await assert.rejects(carProof({ pr: 77, file: shot(), caption: 'x' }, base(j, { store: 'stand-in-bucket', token: () => 't', put })), /403 Forbidden/);
  assert.deepEqual(j.rows, []);
  const write = async () => ({ ok: false, error: 'car_proofs: 404 Not found: Table', written: {} });
  await assert.rejects(carProof({ pr: 77, file: shot(), caption: 'x' }, base(j, { store: `folder:${tmp('row')}`, write })), (e) => !e.refused && /is stored, but its car_proofs row was not written \(car_proofs: 404 Not found: Table\): run the same command again/.test(e.message));
});

/** A car's worktree at its pushed head, a fresh HOME with a local journal, and a gh that logs any call. */
function cliCar() {
  const repo = tmp('repo');
  const home = tmp('home');
  const bin = tmp('bin');
  const ghLog = path.join(bin, 'gh-called');
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$@" >> "${ghLog}"\nexit 1\n`, { mode: 0o755 });
  const git = (...args) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('checkout', '-q', '-b', BRANCH);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git('add', 'a.txt');
  git('commit', '-q', '-m', 'a');
  git('update-ref', `refs/remotes/origin/${BRANCH}`, 'HEAD');
  const env = { ...process.env, HOME: home, RT_GCP_PROJECT: 'none', RT_QUALITY_OFF: '0', PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const proof = (file, caption) => spawnSync(process.execPath, [TOOL, '--pr', '77', '--file', file, '--caption', caption], { cwd: repo, env, encoding: 'utf8' });
  return { home, ghLog, head: git('rev-parse', 'HEAD'), proof };
}

// protects: a proof that reaches GitHub (an upload, a comment) or a CLI that stores nothing in a local deployment's journal
test('#1507 the command calls no gh, copies into the local reports folder and writes one car_proofs row', () => {
  const { home, ghLog, head, proof } = cliCar();
  const run = proof(shot(), 'the new Inbox strip');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(fs.existsSync(ghLog), false, 'gh was called');
  const url = /PROOF screenshot of PR #77 at \w+: (file:\S+)/.exec(run.stdout)?.[1];
  assert.ok(url?.endsWith(`/evidence/proofs/77/${head}/${SHA}.png`), run.stdout);
  assert.deepEqual(fs.readFileSync(fileURLToPath(url)), PNG);
  const db = openDatabase(journalFile(stateDir(home)));
  try {
    const rows = db.prepare('SELECT pr, head, sha256, caption, url, bytes FROM car_proofs').all().map((r) => ({ ...r }));
    assert.deepEqual(rows, [{ pr: 77, head, sha256: SHA, caption: 'the new Inbox strip', url, bytes: PNG.length }]);
  } finally {
    db.close();
  }
});

// protects: [1810-3fda56] a corrected caption run soon after the first, dropped on a local journal while the command says PROOF and exits 0
test('[1810-3fda56] car-proof run again at once with a corrected caption stores the new caption on a local journal', () => {
  const { home, proof } = cliCar();
  const file = shot();
  for (const caption of ['the strip', 'the new Inbox strip', 'the new Inbox strip']) {
    const run = proof(file, caption);
    assert.equal(run.status, 0, run.stderr);
  }
  const db = registerBigQueryFunctions(openDatabase(journalFile(stateDir(home))));
  try {
    assert.deepEqual(db.prepare('SELECT caption FROM car_proofs ORDER BY recorded_at').all().map((r) => r.caption), ['the strip', 'the new Inbox strip']);
    assert.deepEqual(db.prepare('SELECT caption FROM car_proofs_latest').all().map((r) => r.caption), ['the new Inbox strip']);
  } finally {
    db.close();
  }
});
