// A to-do write wakes a running Factory Center (#2101): its server reads the list again with no Refresh and no 5-minute wait.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { TODO_WRITTEN } from '../../train/todo-list.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..', '..');
const raw = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));

const listed = (/** @type {any} */ v) => v.views.todo?.sections?.flatMap((/** @type {any} */ s) => s.items.map((/** @type {any} */ i) => i.md)) ?? [];

// protects: [2101-2f6ac2] an item just added missing from the To-do tab for up to 5 minutes, as if it was never added
test('[2101-2f6ac2] todo-list.mjs --add against a fixture list: a running server publishes the new item within 5 seconds, with no Refresh', async () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'train/ops/server.mjs'), 'utf8'), new RegExp(`const WRITTEN = '${TODO_WRITTEN}';`), 'the server watches the file the write leaves');
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-todo-wake-2101-'));
  const [bare, product, home] = ['origin.git', 'product', 'home'].map((n) => path.join(top, n));
  const git = (/** @type {string[]} */ ...args) => execFileSync('git', ['-C', product, ...args], { stdio: 'ignore' });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  execFileSync('git', ['clone', '-q', bare, product], { stdio: 'ignore' });
  for (const [k, v] of [['user.name', 'fixture'], ['user.email', 'fixture@example.invalid'], ['commit.gpgsign', 'false']]) git('config', k, v);
  git('commit', '-q', '--allow-empty', '-m', 'start');
  git('push', '-q', 'origin', 'main');
  for (const part of ['lib', 'quality', 'train', 'instructions', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(product, 'rational-trains', part), { recursive: true });
  fs.writeFileSync(path.join(product, 'rational-trains', 'train', 'snapshot.mjs'), '');
  fs.mkdirSync(path.join(home, '.rational-trains'), { recursive: true });
  fs.writeFileSync(path.join(home, '.rational-trains', 'snapshot.json'), JSON.stringify({ schema: 2, at: new Date().toISOString(), by: 'heartbeat', deployment: null, repo: 'example-org/example-product', status: raw.calls.status.data.status }));
  const place = 'git origin rt/todo TODO.md';
  const env = { ...process.env, HOME: home, RT_GCP_PROJECT: 'none', RT_TODO_LIST: place, PATH: `${path.join(here, 'fixtures/no-gh')}${path.delimiter}${process.env.PATH}` };
  const todo = (/** @type {string[]} */ ...args) => spawnSync(process.execPath, [path.join(product, 'rational-trains', 'train', 'todo-list.mjs'), '--repo', product, '--place', place, ...args], { env, encoding: 'utf8' });
  const init = todo('--init');
  assert.equal(init.status, 0, init.stderr);

  const child = spawn(process.execPath, [path.join(product, 'rational-trains', 'train', 'ops', 'server.mjs'), '--product', product, '--port', '0'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  const ctrl = new AbortController();
  try {
    const at = await new Promise((resolve, reject) => {
      const heard = (/** @type {Buffer} */ d) => {
        out += d;
        const url = /Factory Center on (http:\/\/127\.0\.0\.1:\d+\/)/.exec(out)?.[1];
        if (url) resolve(url);
      };
      child.stdout.on('data', heard);
      child.stderr.on('data', heard);
      child.once('exit', (code) => reject(new Error(`the server ended (${code}) before it listened: ${out}`)));
    });
    /** @type {any[]} */
    const views = [];
    const res = await fetch(`${at}events`, { signal: ctrl.signal });
    const reader = /** @type {ReadableStreamDefaultReader<Uint8Array>} */ (res.body?.getReader());
    const seen = (/** @type {(v: any) => boolean} */ ok, /** @type {number} */ ms) =>
      new Promise((resolve, reject) => {
        const deadline = setTimeout(() => reject(new Error(`no such view in ${ms} ms: ${out}`)), ms);
        const look = async () => {
          const decoder = new TextDecoder();
          let text = '';
          for (;;) {
            const found = views.find(ok);
            if (found) {
              clearTimeout(deadline);
              return resolve(found);
            }
            const { value, done } = await reader.read();
            if (done) return reject(new Error(`the stream ended: ${out}`));
            text += decoder.decode(value, { stream: true });
            for (let cut = text.indexOf('\n\n'); cut >= 0; cut = text.indexOf('\n\n')) {
              const data = /^event: view\ndata: (.*)$/m.exec(text.slice(0, cut))?.[1];
              text = text.slice(cut + 2);
              if (data) views.push(JSON.parse(data));
            }
          }
        };
        look().catch(reject);
      });
    await seen((v) => v.views.todo?.ok === true, 30_000);

    const added = todo('--add', 'On the side', 'an item added a moment ago');
    assert.equal(added.status, 0, added.stderr);
    const t0 = Date.now();
    assert.ok(fs.existsSync(path.join(home, '.rational-trains', TODO_WRITTEN)));
    const v = await seen((x) => listed(x).includes('an item added a moment ago'), 5000);
    assert.ok(Date.now() - t0 < 5000);
    assert.equal(v.refresh?.mode, 'todo', 'read by the wake, never a Refresh');

    const mark = views.length;
    const snapshot = path.join(home, '.rational-trains', 'snapshot.json');
    fs.writeFileSync(snapshot, JSON.stringify({ ...JSON.parse(fs.readFileSync(snapshot, 'utf8')), at: new Date().toISOString() }));
    assert.equal(todo('--add', 'On the side', 'a second item, beside a snapshot refresh').status, 0);
    const second = 'a second item, beside a snapshot refresh';
    const after = (/** @type {any} */ x) => views.indexOf(x) >= mark;
    const woke = await seen((x) => after(x) && listed(x).includes(second), 10_000);
    const ran = await seen((x) => after(x) && x.refresh?.mode === 'auto', 10_000);
    const from = Math.max(views.indexOf(woke), views.indexOf(ran));
    assert.deepEqual(views.slice(from).filter((x) => !listed(x).includes(second)), [], `the snapshot's refresh keeps the wake's read: ${out}`);
  } finally {
    ctrl.abort();
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await gone;
    }
    fs.rmSync(top, { recursive: true, force: true });
  }
});
