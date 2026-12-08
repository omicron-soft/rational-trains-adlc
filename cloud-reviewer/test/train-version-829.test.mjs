import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { labelHasVersion, noVersionNote, stateOf, trainVersionOf, unreadVersionNote, versionWarning } from '../../quality/project-fields.mjs';
import { stampTrainCars } from '../../quality/prod-verify.mjs';
import { trainBoard } from '../../quality/train-board.mjs';
import { labelWarning, trainMarks } from '../../quality/train-marks.mjs';
import { headOf } from '../../train/signal.mjs';
import { trainRelease, versionLine } from '../../train/train-release.mjs';
import { versionToken } from '../../train/versions.mjs';
import { versionOf } from '../../ci/flag-context.mjs';
import { productRoot } from '../../lib/system-root.mjs';
import { notHeld, oneSide, productTextCheck } from '../../ci/test/fixtures/product.mjs';

const textCheck = await productTextCheck();

const ROOT = productRoot();
// No journal and no close-outs in these tests: a test never reaches BigQuery or GitHub's search.
const OFFLINE = { journalImpl: async () => { throw new Error('no journal in this test'); }, closeOutsImpl: () => new Map() };
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const ROWS = [
  ['**Version:** 0.5.7. The next train release after 0.5.6 (Quiet Depot).', '0.5.7'],
  ['**Version:** 0.5.6. The next train release after 0.5.5 (Atlas).', '0.5.6'],
  ['**Version:** 0.5.8, provisional while this is a draft (`node rational-trains/train/versions.mjs next --train` on 2026-10-12).', '0.5.8'],
  ['**Version:** 0.5.9, taken on 2026-10-12 with `node rational-trains/train/versions.mjs next --train` after cart 1 (#806) arrived.', '0.5.9'],
];
const TEMPLATES = ['.github/ISSUE_TEMPLATE/autopilot-train.md', '.github/ISSUE_TEMPLATE/ambulance-train.md'];
const templateLine = (file) => read(file).split('\n').find((l) => l.startsWith('**Version:**'));
const body = ({ version, state = 'running', kind = 'cart', name = 'TS Setup' }) => [`**Kind:** ${kind} (🛒)`, `**Short name:** ${name}`, version, state && `**State:** ${state}`, '**Manual:** none'].filter(Boolean).join('\n');

test('#829: the label reads the number the Version line opens with', () => {
  for (const [line, want] of ROWS) assert.equal(trainVersionOf({ body: `Baseline: x\n\n${line}\n**State:** arrived`, versions: [] }), want, line);
  assert.equal(trainVersionOf({ body: '**Version:** v0.5.8. The train.', versions: [] }), '0.5.8', 'a v prefix');
  assert.equal(trainVersionOf({ body: '**Version:** `0.5.8` — provisional', versions: [] }), '0.5.8', 'backticks, then a dash');
  assert.equal(trainVersionOf({ body: '**Version:** 0.5.8: the train release', versions: [] }), '0.5.8', 'a colon');
  assert.equal(trainVersionOf({ body: '**Version:** 0.5.8 (provisional)', versions: [] }), '0.5.8', 'a bracket');
  assert.equal(trainVersionOf({ body: '**Version:** 0.5.8.0. Four parts.', versions: [] }), '0.5.8.0', 'four parts, as written');
  for (const file of TEMPLATES) assert.equal(trainVersionOf({ body: templateLine(file), versions: [] }), null, file);
  assert.equal(trainVersionOf({ body: '**Version:** <0.5.x>', versions: [] }), null);
  assert.equal(trainVersionOf({ body: '**Version:** <0.5.x>\n**Version:** 0.5.4. A second line.', versions: [] }), '0.5.4', 'the first line that is not the placeholder');
  assert.equal(trainVersionOf({ body: '**Version:** provisional, 0.5.8 once taken', versions: [] }), null);
  assert.equal(trainVersionOf({ body: '**Version:** next after 0.5.7', versions: ['0.1.9'] }), '0.1.9', 'the cars, as before, when the line gives none');
  for (const typo of ['0.5.8x', '0.5.8.1.2', '0.5', '0.5.8-rc1', '0.5.<x>']) assert.equal(trainVersionOf({ body: `**Version:** ${typo}. A typo.`, versions: [] }), null, typo);
});

test('#829: the label, the signal, the release and the flag context read the line alike', () => {
  for (const [line, want] of ROWS) {
    const b = `**Short name:** X\n${line}\n**State:** ready`;
    assert.equal(versionToken(line.replace(/^\*\*Version:\*\*\s*/, '')), want, line);
    assert.equal(headOf(b).version, want, `signal: ${line}`);
    assert.equal(versionLine(b), `${want}.0`, `release: ${line}`);
    assert.equal(versionOf(b), want, `flag context: ${line}`);
  }
  for (const text of ['0.5.8)', '0.5.8]', '0.5.8—provisional', '0.5.8–x', '0.5.8;', '0.5.8.', '0.5.8']) {
    const b = `**Version:** ${text}`;
    assert.equal(versionToken(text), '0.5.8', text);
    assert.deepEqual([trainVersionOf({ body: b }), headOf(b).version, versionLine(b), versionOf(b)], ['0.5.8', '0.5.8', '0.5.8.0', '0.5.8'], text);
  }
  for (const text of ['0.5.8x', '0.5.8-rc1', '0.5.8.1.2', 'provisional, 0.5.8', '<0.5.x>']) {
    const b = `**Version:** ${text}`;
    assert.equal(trainVersionOf({ body: b }), null, text);
    assert.equal(headOf(b).version, null, text);
    assert.equal(versionOf(b), text === '0.5.8.1.2' ? '0.5.8.1.2' : null, `flag context: ${text}`);
  }
  assert.throws(() => versionLine('**Version:** 0.5.8x'), /which is not a version/);
  assert.throws(() => versionLine('**Version:** provisional, 0.5.8'), /which is not a version/);
  assert.equal(versionLine('**Version:** <0.5.x>'), null);
  for (const file of TEMPLATES) assert.deepEqual([headOf(templateLine(file)).version, versionLine(templateLine(file)), versionOf(templateLine(file))], [null, null, null], file);
});

test('#829: the warning, for a train past draft whose label has no version', () => {
  const none = body({ version: '**Version:** provisional, 0.5.8' });
  assert.equal(noVersionNote(806), '#806: its Version line gives no version, the label has none (write the number first, then a full stop: **Version:** 0.5.x. …)');
  assert.match(noVersionNote(806), /^#806: its Version line gives no version, the label has none/);
  for (const state of ['ready', 'running', 'arrived', 'closed']) assert.equal(versionWarning({ train: 806, issue: { body: body({ version: '**Version:** provisional, 0.5.8', state }) }, versions: [] }), noVersionNote(806), state);
  assert.equal(versionWarning({ train: 806, issue: { body: body({ version: null }) }, versions: [] }), noVersionNote(806), 'no Version line at all');
  assert.equal(versionWarning({ train: 806, issue: { body: body({ version: '**Version:** <0.5.x>' }) }, versions: null }), unreadVersionNote(806), 'the placeholder; the store unread');
  assert.match(unreadVersionNote(806), /^#806: its Version line gives no version; its cars' versions were not read/);
  assert.equal(versionWarning({ train: 806, issue: { body: none }, versions: null, name: '🚅 · 2026-10-05 · Older · v0.1.224–0.1.233 ·' }), null, "the kept name shows its cars' range");
  assert.equal(versionWarning({ train: 806, issue: { body: none }, versions: null, name: '🛒 · 2026-10-12 · TS Setup ·' }), noVersionNote(806), 'the kept name shows none: said');
  assert.equal(versionWarning({ train: 806, issue: { body: none }, versions: [], name: '🛒 · 2026-10-12 · TS Setup ·' }), noVersionNote(806), 'read, none: said');
  assert.equal(versionWarning({ train: 806, issue: { body: body({ version: '**Version:** provisional, 0.5.8', state: 'draft' }) }, versions: [] }), null, 'a draft: its version is provisional');
  assert.equal(versionWarning({ train: 616, issue: { body: '**Short name:** New Release Process' }, versions: [] }), null, 'no State line: from before #705');
  assert.equal(versionWarning({ train: 616, issue: { body: none }, versions: ['0.1.239', '0.5.0.0'] }), null, 'the cars give the label a version');
  for (const [line] of ROWS) assert.equal(versionWarning({ train: 806, issue: { body: body({ version: line }) }, versions: [] }), null, line);
  for (const b of [none, '**State**: Arrived', '<!--\n**State:** ready\n-->\n**State:** draft', '**State:** <draft|ready>', '', '```\n**State:** running\n```\n**State:** draft', '    **State:** ready', ...TEMPLATES.map(read)]) assert.equal(stateOf(b), headOf(b).stateWord, b.slice(0, 40));
  assert.equal(stateOf('```\n**State:** running\n```\n**State:** draft'), 'draft');
  assert.equal(stateOf('    **State:** ready'), null);
  assert.equal(labelHasVersion('🛒 · 2026-10-12 · TS Setup · v0.5.8 ·'), true);
  assert.equal(labelHasVersion('🚅 · 2026-10-11 · Atlas & Flags · v0.5.7 · 🚩 · 🫵⛏️ ·'), true);
  assert.equal(labelHasVersion('🚅 · 2026-10-08 · New Release Process · v0.1.239–0.5.0.0 · 🚩 ·'), true);
  assert.equal(labelHasVersion('🛒 · 2026-10-12 · TS Setup ·'), false);
  assert.equal(labelHasVersion('🚄 2026-10-07 · #588 · Phase 4 close-out (#584 →…'), false);
});

function board(options) {
  let opts = options;
  const calls = [];
  const fields = [
    { id: 'S', name: 'Status', options: [{ id: 'todo', name: 'Todo' }] },
    { id: 'PVTSSF_lAHODiDm884BjIEozhku5XA', name: 'Train', options: opts.map((o) => ({ id: o.id, name: o.name })) },
    { id: 'C', name: 'Car #' },
  ];
  const gh = (args) => {
    calls.push(args);
    const q = String(args.find((a) => String(a).startsWith('query=')) ?? '');
    if (q.startsWith('query=query { node(')) return JSON.stringify({ data: { node: { options: opts } } });
    if (q.includes('updateProjectV2Field')) {
      opts = [...q.matchAll(/\{ (?:id: "([^"]+)", )?name: "([^"]+)", color: (\w+), description: "([^"]*)" \}/g)].map(([, id, name, color, description]) => ({ id: id ?? 'oNew', name, color, description }));
      return JSON.stringify({ data: { updateProjectV2Field: { projectV2Field: { options: opts } } } });
    }
    if (args[0] === 'project' && args[1] === 'view') return 'P';
    if (args[0] === 'project' && args[1] === 'field-list') return JSON.stringify({ fields });
    if (q.includes('projectItems')) return JSON.stringify({ data: { repository: { issue: { url: 'u', projectItems: { nodes: [{ id: 'I', project: { number: 2 } }] } } } } });
    return '{}';
  };
  return { gh, calls, options: () => opts };
}

test('#829: train-board says when the label has no version', { skip: oneSide() }, async () => {
  const run = async (version, { post = true, state = 'running' } = {}) => {
    const b = board([{ id: 'o806', name: '🛒 · 2026-10-12 · TS Setup ·', description: 'train #806', color: 'GRAY' }]);
    const json = () => ({ data: { repository: { issue: { title: 'Autopilot train: 🛒 TS Setup', body: body({ version, state }), createdAt: '2026-10-12T05:00:00Z', subIssues: { nodes: [] } } } } });
    const r = await trainBoard(806, { post, gh: b.gh, json, startImpl: async () => '2026-10-12', versionsImpl: async () => [], tokenImpl: () => 't', manualImpl: async () => ({ manual: null }), sleep() {}, moveImpl: async () => {} });
    assert.equal(r.ok, true, r.error);
    return { warning: r.warning, label: b.options()[0].name };
  };
  const comma = '**Version:** 0.5.8, provisional while this is a draft (…';
  assert.deepEqual(await run(comma), { warning: null, label: '🛒 · 2026-10-12 · TS Setup · v0.5.8 ·' }, 'the comma no longer drops it');
  assert.deepEqual(await run('**Version:** provisional, 0.5.8'), { warning: noVersionNote(806), label: '🛒 · 2026-10-12 · TS Setup ·' });
  assert.equal((await run('**Version:** provisional, 0.5.8', { post: false })).warning, unreadVersionNote(806), 'the dry run too');
  assert.equal((await run(null, { post: false })).warning, unreadVersionNote(806), 'no line at all');
  assert.equal((await run('**Version:** provisional, 0.5.8', { state: 'draft' })).warning, null, 'a draft');
});

test('#829: train-marks keeps watch over the version in each label', async () => {
  const options = [
    { id: 'o807', name: '🛒 · 2026-10-12 · File Splits ·', description: 'train #807', color: 'GRAY' },
    { id: 'o806', name: '🛒 · 2026-10-12 · TS Setup ·', description: 'train #806', color: 'GRAY' },
    { id: 'o805', name: '🛒 · 2026-10-12 · Draft ·', description: 'train #805', color: 'GRAY' },
    { id: 'o780', name: '🛒 · 2026-10-11 · Quiet Depot · v0.5.6 ·', description: 'train #780', color: 'GRAY' },
    { id: 'o588', name: '🚄 2026-10-07 · #588 · Phase 4 close-out', description: 'train #588', color: 'BLUE' },
    { id: 'o590', name: '🛒 · 2026-10-07 · Unread ·', description: 'train #590', color: 'GRAY' },
  ];
  const bodies = {
    807: body({ version: '**Version:** next after the first cart', state: 'arrived', name: 'File Splits' }),
    806: body({ version: ROWS[2][0], state: 'arrived' }),
    805: body({ version: null, state: 'draft', name: 'Draft' }),
    780: body({ version: '**Version:** provisional', state: 'arrived', name: 'Quiet Depot' }),
    588: '**Short name:** Phase 4 close-out',
  };
  const readTrainImpl = (train) => {
    if (!(train in bodies)) throw new Error('HTTP 502');
    return { title: 't', body: bodies[train], cars: [], subIssues: [] };
  };
  const handed = [];
  const manualImpl = async (train, opts) => (handed.push([train, opts.issue?.body ?? null]), { manual: false, open: [], done: [], unread: [] });
  const b = board(options);
  const r = await trainMarks({ ...OFFLINE, gh: b.gh, tokenImpl: () => 't', manualImpl, readTrainImpl });
  assert.deepEqual(r.warnings, [noVersionNote(807), '#806: the label has no version, while its Version line gives 0.5.8: relabel it with train-board.mjs --train 806 --post']);
  assert.deepEqual(r.rows.map((row) => [row.train, row.warning]), [[807, noVersionNote(807)], [806, r.warnings[1]], [805, null], [780, null], [588, null], [590, null]]);
  assert.deepEqual(handed, [[807, bodies[807]], [806, bodies[806]], [805, bodies[805]], [780, bodies[780]], [588, bodies[588]], [590, null]]);
  assert.equal(b.calls.filter((a) => String(a.at(-1)).includes('updateProjectV2Field')).length, 0, 'the warning writes nothing');
  assert.equal(labelWarning({ train: 806, issue: null, name: '🛒 · d · TS Setup ·' }), null, 'unread: not judged');
});

test('#829: prod-verify says it once at the release', async () => {
  const MERGE = 'a'.repeat(40);
  const RELEASE = { number: 820, title: 'v0.5.8.0 train: TS Setup (#806)', state: 'MERGED', headRefName: 'train/0.5.8', baseRefName: 'main', createdAt: '2026-10-12T00:44:48Z', mergedAt: '2026-10-12T00:55:54Z', mergeCommit: { oid: MERGE }, closingIssuesReferences: { nodes: [] }, namedIssue: { number: 806, createdAt: '2026-10-11T10:00:00Z' } };
  const PR = (number, branch, closes) => ({ number, title: `car ${number}`, headRefName: branch, createdAt: '2026-10-12T00:10:00Z', closingIssuesReferences: { nodes: closes.map((n) => ({ number: n, parent: { number: 806 } })) } });
  const gh = (args) => {
    if (args[1] === 'graphql' && /issue\(number: 806\)/.test(args.join(' '))) return { data: { repository: { issue: { title: 'TS Setup', body: '| 1 | #808: a |\n| 2 | #809: b |', createdAt: '2026-10-11T10:00:00Z', subIssues: { nodes: [], pageInfo: { hasNextPage: false } } } } } };
    if (args[1] === 'graphql' && args.includes('base=train/0.5.8')) return { data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: [PR(810, 'feat/808-a', [808]), PR(811, 'feat/809-b', [809])] } } } };
    if (/\/check-runs\?per_page=100&filter=all$/.test(args[1])) return { check_runs: [{ app: { slug: 'cloudflare-workers-and-pages' }, name: 'Cloudflare Pages: acme-app', status: 'completed', conclusion: 'success', completed_at: '2026-10-12T00:58:04Z' }] };
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  for (const warning of [noVersionNote(806), undefined]) {
    const lines = [];
    const r = await stampTrainCars(820, {
      post: true,
      gh,
      fetchImpl: () => ({ node: RELEASE }),
      subsImpl: () => ({ issues: [{ number: 808 }, { number: 809 }] }),
      recordImpl: async () => ({ ok: true }),
      readCarImpl: async (n) => ({ car: { pr: n, car_issue: n === 810 ? 808 : 809, opened_at: '2026-10-12T00:10:00Z' }, events: [], reviews: [], tests: [] }),
      fieldsImpl: async () => ({ ok: true, values: {}, warning }),
      summaryImpl: null,
      sessionsImpl: async () => new Map(),
      statusImpl: async () => {},
      token: 't',
      sleep: () => {},
      log: (line) => lines.push(line),
    });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.cars.length, 2);
    assert.deepEqual(lines.filter((l) => l.startsWith('!!')), warning ? [`!! ${warning}`] : []);
  }
});

test('#829: train-release warns when the line gives no version', { skip: oneSide() }, () => {
  const sh = (cmd, args) => {
    const a = args.join(' ');
    if (a === 'status --porcelain --untracked-files=all') return '';
    if (a === 'rev-parse --abbrev-ref HEAD') return 'train/0.5.8\n';
    if (a.startsWith('rev-parse')) return 'b'.repeat(40);
    if (a === 'show origin/main:VERSION') return '0.5.7.0\n';
    if (a === 'merge-base --is-ancestor origin/main HEAD') return '';
    if (args[0] === 'log' || args[0] === 'fetch') return '';
    throw new Error(`unexpected ${cmd} ${a}`);
  };
  const release = (version) => {
    const lines = [];
    const issue = { title: 'Autopilot train: 🛒 TS Setup', body: `${body({ version, kind: 'standard' })}\n\n| # | car |\n|---|---|\n| 1 | #808: a |\n\n## What's new\n\nNothing you can see changes.\n\n## Rules\n`, cars: [808] };
    const out = trainRelease({ train: 806, dryRun: true, sh, lowerImpl: () => ({ run: 'stand-in', lowered: [], files: [], didNotRun: [], above: [], invalid: [] }), readTrainImpl: () => issue, listDir: (d) => (d === 'changelog.d' ? ['808.md'] : []), readFile: () => '- a (#808)\n', today: () => '2026-10-12', log: (l) => lines.push(l), textCheck });
    return { version: out.version, warnings: lines.filter((l) => l.startsWith('!!')) };
  };
  const said = `!! ${noVersionNote(806)}; released as 0.5.8.0, the next train release after main's 0.5.7.0`;
  assert.deepEqual(release(null), { version: '0.5.8.0', warnings: [said] });
  assert.deepEqual(release('**Version:** <0.5.x>. The number first, then a full stop.'), { version: '0.5.8.0', warnings: [said] });
  assert.deepEqual(release(ROWS[2][0]), { version: '0.5.8.0', warnings: [] });
});

test('#829: the templates state the form, the docs the reading', () => {
  for (const file of TEMPLATES) {
    const line = templateLine(file);
    assert.match(line, /^\*\*Version:\*\* <0\.5\.x>\. \*\*The number first, then a full stop\*\*/, file);
    assert.match(line, /read the number this line opens with/, file);
    assert.equal(trainVersionOf({ body: line, versions: [] }), null, file);
  }
  const metrics = read('docs/designs/quality-metrics.md');
  assert.match(metrics, /### The version in the label \(#829\)/);
  assert.match(metrics, /`versionToken` in `rational-trains\/train\/versions\.mjs`/);
  for (const tool of ['train-board.mjs', 'train-marks.mjs', 'prod-verify.mjs', 'train-release.mjs']) assert.match(metrics.slice(metrics.indexOf('### The version in the label')), new RegExp(tool.replace('.', '\\.')), tool);
  assert.match(read('docs/designs/train-dispatcher.md'), /\(`versionToken`, #829\)/);
});

// protects: the product's release page says how the Version line is read
test("#829: the product's release page states the reading", { skip: notHeld('docs/designs/release-process.md') }, () => {
  assert.match(read('docs/designs/release-process.md'), /read by the number it opens with,\s+whatever follows \(#829\)/);
});
