import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadInstructions, TODO_POINTER, TODO_RULE_SINCE, todoRuleFilesAt } from '../../lib/instructions.mjs';
import { ENV_FILE, loadSettings } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { todoRead, todoView } from '../../train/ops/core/todo.mjs';
import { productFiles } from '../../train/setup/bootstrap.mjs';
import { deploymentStep } from '../../train/setup/steps/30-deployment.mjs';
import { main as wizardMain } from '../../train/setup/wizard.mjs';
import { migrateSettings } from '../../train/update-migrate.mjs';

const ROOT = systemRoot();
const CLI = path.join(ROOT, 'train', 'todo-list.mjs');
const SERVER = path.join(ROOT, 'train', 'status', 'mcp-server.mjs');
const RULE = 'rational-trains/instructions/todo.md';
const PLACE = 'git origin rt/todo TODO.md';
const GITHUB = 'https://github.com/acme/shop.git';
const DISCUSSION = 'https://github.com/acme/shop/discussions/7';
const TRAIN = 'train #9401 (v0.9.1)';
const CAR = '#1301 Show the archive in the Factory Center';

const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'todo-smoke-1299-')));
const at = (name) => path.join(top, name);
const bare = at('origin.git');
const home = at('home');
const ghLog = at('gh-calls');
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const times = (text, s) => text.split(s).length - 1;

function clone(name) {
  const dir = at(name);
  execFileSync('git', ['clone', '-q', bare, dir], { stdio: 'ignore' });
  for (const [k, v] of [['user.name', name], ['user.email', `${name}@example.invalid`], ['commit.gpgsign', 'false']]) git(dir, 'config', k, v);
  return dir;
}

function withCopy(dir, parts) {
  for (const part of parts) fs.cpSync(path.join(ROOT, part), path.join(dir, 'rational-trains', part), { recursive: true });
  return dir;
}

execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
git(bare, 'config', 'receive.denyNonFastForwards', 'true');
fs.mkdirSync(home);
const seed = clone('seed');
fs.writeFileSync(path.join(seed, 'AGENTS.md'), '# Our rules\n\nKeep the tests green.\n');
fs.writeFileSync(path.join(seed, '.gitignore'), `${ENV_FILE}\n`);
git(seed, 'add', '.');
git(seed, 'commit', '-q', '-m', 'start');
git(seed, 'push', '-q', 'origin', 'main');
const product = withCopy(clone('product'), ['lib', 'quality', 'train', 'instructions', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']);
const quiet = withCopy(clone('quiet'), ['instructions']);
const OWN_CLI = path.join(product, 'rational-trains', 'train', 'todo-list.mjs');

const bin = at('bin');
fs.mkdirSync(bin);
fs.writeFileSync(
  path.join(bin, 'gh'),
  `#!${process.execPath}\nrequire('node:fs').appendFileSync(process.env.SMOKE_GH_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');\nif (!process.env.SMOKE_DISCUSSION) { process.stderr.write('gh: no tracker in this smoke\\n'); process.exit(1); }\nprocess.stdout.write(process.env.SMOKE_DISCUSSION);\n`,
  { mode: 0o755 },
);
const ENV = { ...process.env, RT_GCP_PROJECT: 'none', PATH: `${bin}${path.delimiter}${process.env.PATH}`, SMOKE_GH_LOG: ghLog };
delete ENV.RT_TODO_LIST;
delete ENV.SMOKE_DISCUSSION;
const ghCalls = () => (fs.existsSync(ghLog) ? fs.readFileSync(ghLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const node = (script, args, { cwd = product, env = {} } = {}) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env: { ...ENV, ...env } });
const todo = (...args) => node(OWN_CLI, args);
const todoIn = (dir, ...args) => node(CLI, ['--repo', dir, ...args], { cwd: dir });
const later = (dir, ...args) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, '--repo', dir, '--place', PLACE, ...args], { env: ENV });
    let [stdout, stderr] = ['', ''];
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
const ok = (r) => (assert.equal(r.status, 0, `${r.stdout}${r.stderr}`), r.stdout);
const shown = (...args) => JSON.parse(ok(todo('--show', '--json', ...args)));
const itemOf = (words, read = shown()) => read.sections.flatMap((s) => s.items).find((i) => i.md.includes(words));
const listText = () => git(bare, 'show', 'rt/todo:TODO.md');
const archiveText = () => git(bare, 'show', 'rt/todo:TODO.archive.md');
const envText = (dir) => fs.readFileSync(path.join(dir, ENV_FILE), 'utf8');
const settingOf = (dir) => loadSettings({ env: {}, root: dir, localDir: null, repoRoot: dir }).get('todoList') ?? null;

function overMcp(env = {}) {
  const r = spawnSync(process.execPath, [SERVER, '--product', product], { input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'todo', arguments: {} } })}\n`, encoding: 'utf8', env: { ...ENV, ...env }, timeout: 60_000 });
  const reply = JSON.parse(r.stdout.split('\n').find(Boolean) ?? 'null');
  assert.ok(reply?.result?.structuredContent, `${r.stdout}${r.stderr}`);
  return reply.result.structuredContent;
}

async function wizard(dir, answers) {
  const said = [];
  const io = {
    root: dir,
    home,
    env: {},
    dryRun: false,
    tty: false,
    run: (file, args) => {
      if (file !== 'git') return { status: 0, stdout: '', stderr: '' };
      return args.at(-2) === 'get-url' ? { status: 0, stdout: `${GITHUB}\n`, stderr: '' } : spawnSync(file, args, { encoding: 'utf8' });
    },
    gh: () => assert.fail('the wizard asked the tracker'),
    say: (line) => said.push(line),
    ask: async () => false,
    prompt: async () => '',
    settings: () => loadSettings({ env: {}, root: dir, localDir: null, repoRoot: dir }),
  };
  const file = at(`answers-${path.basename(dir)}.json`);
  fs.writeFileSync(file, JSON.stringify(answers));
  const facts = (id, value) => ({ id, title: id, detect: () => value, questions: () => [], apply: () => ({ lines: [], status: 0, commands: [] }) });
  const machine = { cloud: false, gcloud: { installed: false, account: false, project: null }, gh: { project: false } };
  const keys = { claude: 'found', via: { claude: 'the subscription' } };
  const status = await wizardMain(['--answers', file], { io, steps: [facts('machine', machine), facts('keys', keys), deploymentStep(() => ({ lines: [], status: 0 }))] });
  return { status, text: said.join('\n') };
}

function reached(root) {
  const loaded = loadInstructions(root);
  assert.ok(loaded.links.includes(RULE), `${root}: a session's start links ${RULE}`);
  assert.equal(loaded.text.split(TODO_POINTER).length - 1, 1, 'the pointer once');
  assert.ok(fs.existsSync(path.join(root, RULE)), 'the link leads to the installed rule');
}

const productState = () => [git(product, 'rev-parse', '--abbrev-ref', 'HEAD'), git(product, 'status', '--porcelain'), git(product, 'branch', '--list', 'rt/todo')];
let productBefore;

test.after(() => fs.rmSync(top, { recursive: true, force: true }));

// protects: the rule unreachable after setup or the update, or the chosen git place lost between the wizard and the list
test('setup: the update crossing 0.7.33 and a fresh setup make the rule reachable; the wizard keeps rt/todo as the git place', async () => {
  const due = Object.keys(todoRuleFilesAt(product)).toSorted();
  assert.deepEqual(migrateSettings({ root: product, from: '0.7.32', to: TODO_RULE_SINCE, env: { HOME: home } }).files.toSorted(), due);
  reached(product);
  const chosen = await wizard(product, { 'deployment.RT_TODO_LIST': 'rt/todo' });
  assert.equal(chosen.status, 0, chosen.text);
  assert.match(chosen.text, /the to-do list: git origin rt\/todo TODO\.md; `node [\w/-]*todo-list\.mjs --init`/);
  const kept = envText(product);
  assert.equal(times(kept, 'RT_TODO_LIST='), 1);
  assert.equal(settingOf(product), PLACE);
  const rerun = await wizard(product, {});
  assert.equal(rerun.status, 0, rerun.text);
  assert.equal(envText(product), kept, 'a rerun keeps the place it wrote');

  for (const [rel, text] of Object.entries(productFiles(quiet, 'shop').add)) {
    if (text == null) continue;
    fs.mkdirSync(path.dirname(path.join(quiet, rel)), { recursive: true });
    fs.writeFileSync(path.join(quiet, rel), text);
  }
  reached(quiet);
  const plain = await wizard(quiet, {});
  assert.equal(plain.status, 0, plain.text);
  assert.match(plain.text, /the to-do list: none/);
  assert.equal(settingOf(quiet), null, 'none by default: no line');
  productBefore = productState();
});

const ITEMS = [
  ['Candidates', `${CAR}: the archive is read by nobody; whose: a session (auto)`],
  ['Candidates', '~~Write the list through the Discussion API~~ superseded: a push is refused when the remote moved'],
  ['Waits for', "Decide where the product's list lives: the recommended option is rt/todo; whose: the owner"],
  ['On the side', 'Name the archive file in the docs; whose: a session (manual)'],
];

// protects: the list written at the configured place and read otherwise by the CLI and by the Factory Center
test('the list: --init and --add at the configured place; --show, the status MCP and the To-do tab read the same', () => {
  assert.match(ok(todo('--init')), /^start rt\/todo: pushed [0-9a-f]{12} to rt\/todo$/m);
  assert.match(ok(todo('--init')), /the list is there already: nothing to write/);
  for (const [section, text] of ITEMS) assert.match(ok(todo('--add', section, text)), /^add to "[^"]+": pushed/);
  assert.match(ok(todo('--add', 'Waits for', ITEMS[2][1])), /already in "Waits for you": nothing to write/);
  const cli = shown();
  assert.equal(cli.head, git(bare, 'rev-parse', 'rt/todo'));
  const mcp = overMcp();
  assert.deepEqual([mcp.state, mcp.place, mcp.head, mcp.sections, mcp.archived], ['listed', PLACE, cli.head, cli.sections, cli.archived]);
  const tab = todoView({ todo: todoRead({ ok: true, data: mcp, ms: 0 }) });
  const labelled = (sections) => sections.filter((s) => s.items.length).map((s) => [s.label, s.items.map((i) => i.md)]);
  assert.deepEqual(labelled(tab.sections), labelled(cli.sections));
  assert.deepEqual(labelled(cli.sections).map(([label, items]) => [label, items.length]), [['Waits for you', 1], ['Candidates for cars', 2], ['On the side', 1]]);
  assert.deepEqual(productState(), productBefore, 'the checkout keeps its branch and files: the list lives on rt/todo alone');
});

// protects: a session's open item added twice, or added against a decision the list records
test('reconcile: --show --item names an overlap, a contradiction and a new item', () => {
  const read = shown('--item', `${CAR}, from the owner's list`, '--item', 'write the list through the Discussion API with a re-read', '--item', 'a dashboard for reviewers');
  assert.deepEqual(read.reconcile.map((v) => [v.verdict, v.section ?? null]), [['overlap', 'Candidates for cars'], ['contradiction', 'Candidates for cars'], ['new', null]]);
  assert.equal(read.reconcile[0].rev, itemOf('#1301', read).rev);
  assert.match(ok(todo('--show', '--item', 'a dashboard for reviewers')), /^Reconcile:\n- new: a dashboard for reviewers$/m);
});

// protects: train-groom's to-do steps reaching the tracker, ticking over a changed item, or leaving a taken item in the list
test("the groom: --show offers the candidate, --tick with the train's evidence moves it to the archive, the close-out's tick too", () => {
  const offered = shown('--item', CAR).reconcile[0];
  assert.equal(offered.verdict, 'overlap');
  const evidence = `${TRAIN}, car #1301`;
  assert.match(ok(todo('--tick', offered.rev, '--expect', offered.rev, '--evidence', evidence)), new RegExp(`^tick ${offered.rev}; archive 1: pushed`));
  const ticked = git(bare, 'rev-parse', 'rt/todo');
  assert.ok([0, 1].includes(todo('--tick', offered.rev, '--expect', offered.rev, '--evidence', evidence).status), 'the step run again is done or refused, never failed');
  assert.match(ok(todo('--tick', '#1301', '--expect', offered.rev, '--evidence', evidence)), /already ticked with this evidence: nothing to write/);
  assert.equal(git(bare, 'rev-parse', 'rt/todo'), ticked, 'and writes nothing');
  assert.equal(times(listText(), '#1301'), 0);
  assert.match(archiveText(), new RegExp(`## Candidates for cars\\n\\n- \\[x\\] ${CAR}.*\\*\\*Done:\\*\\* ${TRAIN.replace(/[()]/g, '\\$&')}, car #1301$`, 'm'));
  assert.deepEqual(((v) => [v.verdict, v.section])(shown('--item', CAR).reconcile[0]), ['already solved', 'Candidates for cars, archived']);

  ok(todo('--add', 'Next stage', `Train #9401 (v0.9.1), To-do in Git: car #1301`));
  const train = itemOf('Train #9401');
  ok(todo('--edit', train.rev, '--expect', train.rev, 'Train #9401 (v0.9.1), To-do in Git: car #1301, riding'));
  const stale = todo('--tick', 'Train #9401', '--expect', train.rev, '--evidence', 'arrived');
  assert.deepEqual([stale.status, /refused: the item changed since it was read/.test(stale.stderr)], [1, true], `a tick over the item changed since --show is refused: ${stale.stderr}`);
  const riding = itemOf('Train #9401');
  assert.match(ok(todo('--tick', riding.rev, '--expect', riding.rev, '--evidence', 'arrived, v0.9.1 on main')), /archive 1: pushed/);
  assert.deepEqual([times(listText(), 'Train #9401'), times(archiveText(), 'Train #9401'), times(archiveText(), '## Next stage: the trains')], [0, 1, 1]);
  assert.deepEqual(ghCalls(), [], 'no to-do command of a git place calls the tracker');
});

// protects: an independent edit lost under concurrent writers, or one writer's change laid over another's on the same item
test('writers: three clones at once all stand, never forced; two changes of one item, one stands and the other is refused', async () => {
  const head = git(bare, 'rev-parse', 'rt/todo');
  const clones = ['a', 'b', 'c'].map(clone);
  const adds = await Promise.all(clones.map((dir, n) => later(dir, '--add', 'On the side', `Writer ${n}: an independent item`)));
  for (const r of adds) ok(r);
  for (const n of [0, 1, 2]) assert.equal(times(listText(), `Writer ${n}:`), 1);
  assert.equal(git(bare, 'rev-list', '--count', `${head}..rt/todo`), '3');
  assert.equal(git(bare, 'rev-list', '--count', '--merges', 'rt/todo'), '0', 'each write a child of the last');

  const { rev } = itemOf('Decide where');
  const texts = ['the recommended option, rt/todo, chosen', 'a wiki page instead'];
  const edits = await Promise.all(texts.map((t, n) => later(clones[n], '--edit', 'Decide where', '--expect', rev, `Decide where the product's list lives: ${t}`)));
  assert.deepEqual(edits.map((r) => r.status).toSorted(), [0, 1], edits.map((r) => r.stderr).join('\n'));
  const lost = edits.findIndex((r) => r.status === 1);
  assert.match(edits[lost].stderr, /refused: the item changed since it was read/);
  assert.deepEqual([times(listText(), texts[1 - lost]), times(listText(), texts[lost])], [1, 0]);
});

// protects: a session relying on the list's code-dependent items after main or a train branch moved past its snapshot
test('the snapshot: --show says behind once main and a train branch move, and the next write refreshes it', () => {
  assert.match(ok(todo('--show')), /^Snapshot: current with main and the train branches$/m);
  git(seed, 'commit', '-q', '--allow-empty', '-m', 'moved');
  git(seed, 'push', '-q', 'origin', 'main', 'main:train/0.9.1');
  git(seed, 'commit', '-q', '--allow-empty', '-m', 'a car');
  git(seed, 'push', '-q', 'origin', 'HEAD:train/0.9.1');
  assert.match(ok(todo('--show')), /^Snapshot: behind: main moved past it: [0-9a-f]{12} then, [0-9a-f]{12} now; train\/0\.9\.1 is new since it, at [0-9a-f]{12}$/m);
  ok(todo('--add', 'Exploring', 'Read the archive in the weekly report'));
  assert.match(listText(), /^\*\*Snapshot\*\* .*`train\/0\.9\.1` `[0-9a-f]{12}` \(1 ahead\)$/m);
  assert.match(ok(todo('--show')), /^Snapshot: current/m);
});

// protects: a list kept in a Discussion written to, or read otherwise by the CLI and the Factory Center
test('a Discussion: --show and the status MCP read it the same through gh, and every write is refused', () => {
  const refs = git(bare, 'for-each-ref');
  const body = '## Candidates for cars\n\n- [ ] **From the Discussion** #1302\n';
  const env = { SMOKE_DISCUSSION: JSON.stringify({ data: { repository: { discussion: { url: DISCUSSION, title: 'To-do', body, updatedAt: '2026-11-19T09:00:00Z' } } } }) };
  const cli = JSON.parse(ok(node(OWN_CLI, ['--place', DISCUSSION, '--show', '--json'], { env })));
  const mcp = overMcp({ ...env, RT_TODO_LIST: DISCUSSION });
  assert.deepEqual([cli.state, mcp.state, mcp.url, mcp.sections], ['listed', 'listed', DISCUSSION, cli.sections]);
  assert.equal(itemOf('From the Discussion', cli).md, '**From the Discussion** #1302');
  for (const write of [['--add', 'Candidates', 'x'], ['--init'], ['--tick', 'From', '--expect', 'abc', '--evidence', 'x']]) {
    const r = node(OWN_CLI, ['--place', DISCUSSION, ...write], { env });
    assert.deepEqual([r.status, /read by --show and never written/.test(r.stderr)], [1, true], `${write[0]}: ${r.stderr}`);
  }
  const calls = ghCalls();
  assert.equal(calls.length, 2, 'one read each for --show and the MCP');
  assert.ok(calls.every((c) => c[0] === 'api' && c[1] === 'graphql' && !c.join(' ').includes('mutation')), JSON.stringify(calls));
  assert.equal(git(bare, 'for-each-ref'), refs);
});

// protects: none, set or given, writing a list, touching a repository, or changing a setting already there
test('none: every command prints what it would do and leaves the repositories and the settings as they were', async () => {
  const before = () => [git(bare, 'for-each-ref'), git(quiet, 'for-each-ref'), git(quiet, 'status', '--porcelain'), envText(quiet), envText(product), ...productState()];
  const was = before();
  const commands = [['--init'], ['--add', 'Candidates', 'Something'], ['--tick', 'x', '--expect', 'y', '--evidence', 'z'], ['--edit', 'x', '--expect', 'y', 'Something else'], ['--show']];
  for (const args of commands) {
    assert.match(ok(todoIn(quiet, ...args)), /^RT_TODO_LIST is unset: no list, nothing written\./);
    assert.match(ok(todoIn(product, '--place', 'none', ...args)), /^RT_TODO_LIST is none: no list, nothing written\./);
  }
  assert.match(ok(todoIn(quiet, '--tick', 'x', '--expect', 'y', '--evidence', `${TRAIN}, car #1301`)), /The change: tick "x" \(y\): \*\*Done:\*\* train #9401/);
  for (const answer of [{}, { 'deployment.RT_TODO_LIST': 'none' }]) assert.equal((await wizard(quiet, answer)).status, 0);
  assert.deepEqual(before(), was);
});

// protects: a list or archive that reads right only in the checkout that wrote it
test('another clone reads the same list and archive: every item once, the done ones archived', () => {
  const reader = clone('reader');
  const there = JSON.parse(ok(todoIn(reader, '--place', PLACE, '--show', '--json')));
  const here = shown();
  assert.deepEqual([there.head, there.sections, there.archived], [here.head, here.sections, here.archived]);
  git(reader, 'fetch', '-q', 'origin', 'rt/todo');
  const [list, archive] = ['TODO.md', 'TODO.archive.md'].map((file) => git(reader, 'show', `FETCH_HEAD:${file}`));
  for (const words of ['Writer 0:', 'Writer 1:', 'Writer 2:', 'Decide where', 'Name the archive file', 'Read the archive in the weekly']) assert.deepEqual([times(list, words), times(archive, words)], [1, 0], words);
  for (const words of ['#1301 Show the archive', 'Train #9401']) assert.deepEqual([times(list, words), times(archive, words)], [0, 1], words);
  assert.deepEqual(there.archived.map((s) => [s.label, s.items.length]), [['Candidates for cars', 1], ['Next stage: the trains', 1]]);
});
