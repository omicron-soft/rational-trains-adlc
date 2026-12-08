// The Factory Center's Refresh rebuilds the snapshot and waits for it (#1846), on a product's own copy with a stand-in writer.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..', '..');
const raw = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));
const JOURNAL_DOWN = 'the journal was not read (query: 503)';

/** The copy's snapshot writer, stood in for: #9104 moved to running, or a failure saying `fails`. */
const standIn = (/** @type {string | null} */ fails = null) => `import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
if (${JSON.stringify(fails)}) { process.stderr.write(${JSON.stringify(`== snapshot: ${fails}\n`)}); process.exit(1); }
const file = path.join(os.homedir(), '.rational-trains', 'snapshot.json');
const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
for (const t of snap.status.trains) if (t.train === 9104) t.state = 'running';
snap.at = new Date().toISOString();
fs.writeFileSync(file, JSON.stringify(snap));
console.log('== snapshot: ' + file);
`;

const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'ignore' });

/** A repository of its own whose rt/todo holds the to-do list, `put` committing its unticked items. */
function todoRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-refresh-todo-'));
  git(repo, 'init', '-q', '-b', 'rt/todo');
  const put = (/** @type {string[]} */ items) => {
    fs.writeFileSync(path.join(repo, 'TODO.md'), `## Next stage\n\n${items.map((i) => `- [ ] ${i}\n`).join('')}`);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'list');
  };
  return { repo, put };
}

async function factory({ todo = '' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-refresh-product-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-refresh-home-'));
  if (todo) git(dir, 'init', '-q');
  else fs.mkdirSync(path.join(dir, '.git'));
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(dir, 'rational-trains', part), { recursive: true });
  const writer = path.join(dir, 'rational-trains', 'train', 'snapshot.mjs');
  fs.writeFileSync(writer, standIn());
  fs.mkdirSync(path.join(home, '.rational-trains'));
  const status = structuredClone(raw.calls.status.data.status);
  fs.writeFileSync(path.join(home, '.rational-trains', 'snapshot.json'), JSON.stringify({ schema: 2, at: new Date().toISOString(), by: 'heartbeat', deployment: null, repo: 'example-org/example-product', status }));
  const child = spawn(process.execPath, [path.join(dir, 'rational-trains', 'train', 'ops', 'server.mjs'), '--product', dir, '--port', '0'], { env: { ...process.env, HOME: home, RT_GCP_PROJECT: 'none', RT_TODO_LIST: todo, PATH: `${path.join(here, 'fixtures/no-gh')}${path.delimiter}${process.env.PATH}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await gone;
    }
    // #1919: under coverage the copy stays for v8-lcov.mjs (as ops-core's), never the stand-in, which would read as the real writer
    if (process.env.NODE_V8_COVERAGE) fs.rmSync(writer, { force: true });
    else fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  };
  const at = await new Promise((resolve, reject) => {
    const heard = (/** @type {Buffer} */ d) => {
      out += d;
      const url = /Factory Center on (http:\/\/127\.0\.0\.1:\d+\/)/.exec(out)?.[1];
      if (url) resolve(url);
    };
    child.stdout.on('data', heard);
    child.stderr.on('data', heard);
    child.once('exit', (code) => reject(new Error(`the server ended (${code}) before it listened: ${out}`)));
  }).catch(async (error) => {
    await close();
    throw error;
  });
  return { at: /** @type {string} */ (at), out: () => out, writer, close };
}

/** Every view the server pushes on /events, as the page reads them: a later view never hides an earlier one. @param {string} at @param {() => string} said */
async function views(at, said) {
  const ctrl = new AbortController();
  const res = await fetch(`${at}events`, { signal: ctrl.signal });
  const reader = /** @type {ReadableStreamDefaultReader<Uint8Array>} */ (res.body?.getReader());
  /** @type {any[]} */
  const got = [];
  /** @type {Set<() => void>} */
  const waits = new Set();
  void (async () => {
    const decoder = new TextDecoder();
    let text = '';
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      text += decoder.decode(value, { stream: true });
      for (let cut = text.indexOf('\n\n'); cut >= 0; cut = text.indexOf('\n\n')) {
        const data = /^event: view\ndata: (.*)$/m.exec(text.slice(0, cut))?.[1];
        text = text.slice(cut + 2);
        if (data) got.push(JSON.parse(data));
      }
      for (const w of waits) w();
    }
  })();
  return {
    mark: () => got.length,
    /** The first view pushed from `from` on that `seen` accepts. @param {number} from @param {(v: any) => unknown} seen */
    next: (from, seen) => new Promise((resolve, reject) => {
      const check = () => {
        const v = got.slice(from).find(seen);
        if (!v) return;
        clearTimeout(deadline);
        waits.delete(check);
        resolve(v);
      };
      const deadline = setTimeout(() => {
        waits.delete(check);
        reject(new Error(`no such view pushed in 30 s: ${said()}`));
      }, 30_000);
      waits.add(check);
      check();
    }),
    close: () => ctrl.abort(),
  };
}

/** One Refresh asked: the view that answers it, pushed after the ask. @param {Awaited<ReturnType<typeof factory>>} f @param {Awaited<ReturnType<typeof views>>} page @param {'now' | 'full'} mode @param {() => void} [late] */
async function refreshed(f, page, mode, late = () => {}) {
  const from = page.mark();
  assert.equal((await fetch(`${f.at}refresh?mode=${mode}`, { method: 'POST' })).status, 202);
  late();
  return page.next(from, (v) => v.refresh?.snapshot);
}

const running = (/** @type {any} */ v) => v.views.line.running.map((/** @type {any} */ t) => t.n).sort();

test('[1846-1f2a4b] POST /refresh rebuilds the snapshot and waits for it: a train moved a moment before reads its new state on the page', async () => {
  const f = await factory();
  const page = await views(f.at, f.out);
  try {
    assert.deepEqual(running(await page.next(0, (v) => v.views.line.running.length)), [9103], 'the snapshot the heartbeat wrote');

    const now = await refreshed(f, page, 'now');
    assert.deepEqual([running(now), now.refresh.snapshot], [[9103, 9104], { ok: true, why: null }], `the rebuilt snapshot, read by the same refresh: ${f.out()}`);
    assert.match(f.out(), /Refresh: train\/snapshot\.mjs --now, waited for/);

    fs.writeFileSync(f.writer, standIn(JOURNAL_DOWN));
    assert.deepEqual((await refreshed(f, page, 'full')).refresh.snapshot, { ok: false, why: JOURNAL_DOWN }, 'Refresh all rebuilds it too, and says why it was not');
  } finally {
    page.close();
    await f.close();
  }
});

// protects: [1911-c3e2a1] a Refresh's answer reaches a reader who comes late, after the journal read Refresh all starts has pushed newer views (#1911)
test('[1911-c3e2a1] ten Refreshes and Refresh alls in a row on one server, the reader stalled after each ask, each read its own rebuilt snapshot', async () => {
  const f = await factory();
  const page = await views(f.at, f.out);
  const late = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  try {
    await page.next(0, (v) => v.views.line.running.length);
    for (let round = 1; round <= 10; round += 1) {
      fs.writeFileSync(f.writer, standIn());
      const now = await refreshed(f, page, 'now', late);
      assert.deepEqual([running(now), now.refresh.snapshot], [[9103, 9104], { ok: true, why: null }], `round ${round}, Refresh: ${f.out()}`);
      fs.writeFileSync(f.writer, standIn(JOURNAL_DOWN));
      assert.deepEqual((await refreshed(f, page, 'full', late)).refresh.snapshot, { ok: false, why: JOURNAL_DOWN }, `round ${round}, Refresh all: ${f.out()}`);
    }
    assert.match(f.out(), /journal read \(/, 'the journal read that pushes views after the answer ran');
  } finally {
    page.close();
    await f.close();
  }
});

const listed = (/** @type {any} */ v) => v.views.todo.sections.flatMap((/** @type {any} */ s) => s.items.map((/** @type {any} */ i) => i.md));

test('#1919 a Refresh reads the to-do list again: an edit since the last read reaches the page, a read that fails keeps the list read before', async () => {
  // protects: #1846's Refresh leaving the page on a to-do list read before it, or a failed read blanking the list it showed
  const { repo, put } = todoRepo();
  put(['the first item']);
  const f = await factory({ todo: `git ${repo} rt/todo TODO.md` });
  const page = await views(f.at, f.out);
  try {
    assert.deepEqual(listed(await page.next(0, (v) => v.views.todo?.ok)), ['the first item'], `the list the server read at its start: ${f.out()}`);

    put(['the first item', 'one added since']);
    const now = await refreshed(f, page, 'now');
    assert.deepEqual([listed(now), now.refresh.snapshot], [['the first item', 'one added since'], { ok: true, why: null }], `Refresh reads the list again: ${f.out()}`);

    git(repo, 'branch', '-m', 'rt/todo', 'gone');
    const failed = await refreshed(f, page, 'now');
    assert.deepEqual([failed.views.todo.ok, listed(failed)], [true, ['the first item', 'one added since']], `a list not read keeps the one read before: ${f.out()}`);
  } finally {
    page.close();
    await f.close();
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
