import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { todoRead, todoView } from '../../train/ops/core/todo.mjs';
import { NOT_SET } from '../../train/ops/node/todo-source.mjs';
import { placeOf, writeChange } from '../../train/todo-list.mjs';

const ROOT = systemRoot();
const SERVER = path.join(ROOT, 'train', 'status', 'mcp-server.mjs');
const CLI = path.join(ROOT, 'train', 'todo-list.mjs');
const PLACE = 'git origin rt/todo TODO.md';
const DISCUSSION = 'https://github.com/example-owner/example-repo/discussions/7';
const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'status-todo-'));
const bare = path.join(root, 'remote.git');
const product = path.join(root, 'product');
const bin = path.join(root, 'bin');
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
execFileSync('git', ['clone', '-q', bare, product], { stdio: 'ignore' });
for (const [k, v] of [['user.name', 'a'], ['user.email', 'a@example.invalid'], ['commit.gpgsign', 'false']]) git(product, 'config', k, v);
fs.writeFileSync(path.join(product, 'README.md'), 'product\n');
git(product, 'add', 'README.md');
git(product, 'commit', '-q', '-m', 'start');
git(product, 'push', '-q', 'origin', 'main');
for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(product, 'rational-trains', part), { recursive: true });
for (const branch of ['rt/todo', 'rt/empty']) writeChange(product, placeOf(`git origin ${branch} TODO.md`), { kind: 'init' });
for (const [section, text] of [['Candidates', 'Ship the reader #1298'], ['Waits for', 'Pick the wiki or the branch'], ['Candidates', 'Archive done items #1297']]) writeChange(product, placeOf(PLACE), { kind: 'add', section, text });
const listed = JSON.parse(spawnSync(process.execPath, [CLI, '--repo', product, '--place', PLACE, '--show', '--json'], { encoding: 'utf8' }).stdout);
const done = listed.sections.flatMap((/** @type {any} */ s) => s.items).find((/** @type {any} */ i) => i.md.includes('#1297'));
writeChange(product, placeOf(PLACE), { kind: 'tick', match: '#1297', expect: done.rev, evidence: 'PR #2' });
const prose = execFileSync('git', ['-C', product, 'hash-object', '-w', '--stdin'], { input: 'Just a note, not a list.\n', encoding: 'utf8' }).trim();
const tree = execFileSync('git', ['-C', product, 'mktree'], { input: `100644 blob ${prose}\tTODO.md\n`, encoding: 'utf8' }).trim();
git(product, 'push', '-q', 'origin', `${git(product, 'commit-tree', tree, '-m', 'prose')}:refs/heads/rt/prose`);
fs.mkdirSync(bin);
const body = '## Candidates for cars\n\n- [ ] **From the Discussion** #1298\n';
fs.writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(JSON.stringify({ data: { repository: { discussion: { url: DISCUSSION, title: 'To-do', body, updatedAt: '2026-11-19T09:00:00Z' } } } }))});\n`, { mode: 0o755 });
const ENV = { ...process.env, RT_GCP_PROJECT: 'none', PATH: `${bin}${path.delimiter}${process.env.PATH}` };

/** @param {string} value RT_TODO_LIST's value */
function overMcp(value) {
  const r = spawnSync(process.execPath, [SERVER, '--product', product], { input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'todo', arguments: {} } })}\n`, encoding: 'utf8', env: { ...ENV, RT_TODO_LIST: value }, timeout: 60_000 });
  const reply = JSON.parse(r.stdout.split('\n').find(Boolean) ?? 'null');
  assert.ok(reply?.result?.structuredContent, `${value}: ${r.stdout}${r.stderr}`);
  return reply.result.structuredContent;
}
const overCli = (/** @type {string} */ value) => spawnSync(process.execPath, [CLI, '--repo', product, '--place', value, '--show', '--json'], { encoding: 'utf8', env: ENV });
const shown = (/** @type {any[]} */ sections) => sections.filter((s) => s.items.length).map((s) => [s.label, s.items.map((/** @type {any} */ i) => i.md)]);

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

// protects: the CLI and the Factory Center reading one configured list two ways, in git or in a Discussion (#1298's done-when)
test('the same list reads the same through --show, the status MCP and the To-do tab', () => {
  const before = git(product, 'status', '--porcelain');
  for (const value of [PLACE, DISCUSSION]) {
    const cli = overCli(value);
    assert.equal(cli.status, 0, cli.stderr);
    const [want, got] = [JSON.parse(cli.stdout), overMcp(value)];
    assert.deepEqual([got.state, got.place, got.head, got.sections, got.archived], [want.state, value, want.head, want.sections, want.archived], value);
    assert.equal(got.state, 'listed');
    const tab = todoView({ todo: todoRead({ ok: true, data: got, ms: 0 }) });
    assert.deepEqual(shown(tab.sections), shown(want.sections), `${value}: the tab parses the text the reader read`);
  }
  const git1 = overMcp(PLACE);
  assert.deepEqual(git1.archived.map((/** @type {any} */ s) => [s.label, s.items.map((/** @type {any} */ i) => i.done)]), [['Candidates for cars', [true]]]);
  assert.match(git1.updated_at, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual([git1.url, overMcp(DISCUSSION).url], [null, DISCUSSION], 'a bare path has no page to link; a Discussion its own');
  assert.equal(git(product, 'status', '--porcelain'), before, 'nothing written into the checkout');
});

// protects: an unreachable, missing or malformed place, or none set, said as an empty list (#1298)
test('an empty list is empty; a place not read, holding no list or no list text is said as such, by both', () => {
  const empty = overMcp('git origin rt/empty TODO.md');
  assert.deepEqual([empty.state, empty.sections.every((/** @type {any} */ s) => !s.items.length), todoRead({ ok: true, data: empty, ms: 0 }).ok], ['empty', true, true]);
  const cases = [
    ['git origin rt/none TODO.md', 'missing', /rt\/none does not exist yet: --init creates it/, 1],
    [`git ${path.join(root, 'gone.git')} rt/todo TODO.md`, 'unavailable', /^git ls-remote: /, 2],
    ['git origin rt/prose TODO.md', 'malformed', /holds text but no list/, 1],
  ];
  for (const [value, state, why, exit] of cases) {
    const got = overMcp(String(value));
    assert.deepEqual([got.state, got.sections, why instanceof RegExp && why.test(got.why)], [state, undefined, true], `${value}: ${got.why}`);
    const cli = overCli(String(value));
    assert.deepEqual([cli.status, cli.stderr.includes(got.why)], [exit, true], `the CLI says the same: ${cli.stderr}`);
    assert.deepEqual(((t) => [t.ok, t.error, t.destination])(todoRead({ ok: true, data: got, ms: 0 })), [false, got.why, value]);
  }
  assert.deepEqual(((n) => [n.state, n.why])(overMcp('none')), ['none', NOT_SET]);
});
