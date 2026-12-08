// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { main as compareMain, PAIRING_SCHEMA, objectionsOf, tally, validPairs } from '../../market/compare.mjs';
import { decodeEntities, main as panelMain, SCHEMAS, screenshotsNote, textOf, vertexAsk } from '../../market/panel.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const made = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-compare-'));
  made.push(dir);
  return dir;
};
after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const settings = () => loadSettings({ env: {}, root: null, localDir: null });
const personaOf = (prompt) => /\n(\{.*\})\n/.exec(prompt)[1];
const isAnswer = (c) => c.schema?.properties?.would_join_waitlist !== undefined;

const ANSWERS = {
  before: {
    'one-0': { biggest_objection: 'Price', other_objections: ['Lock-in @octocat', 'none'], would_join_waitlist: 'no' },
    'one-1': { biggest_objection: 'Security', other_objections: [], would_join_waitlist: 'maybe' },
    'one-2': { biggest_objection: 'Trust', other_objections: [], would_join_waitlist: 'yes' },
    'two-0': { biggest_objection: 'Setup', other_objections: [], would_join_waitlist: 'yes' },
    'two-1': () => {
      throw new Error('HTTP 503: overloaded');
    },
    'two-2': { biggest_objection: 'Setup time', other_objections: ['Support', 'setup time'], would_join_waitlist: 'maybe' },
  },
  after: {
    'one-0': { biggest_objection: 'Cost is high', other_objections: ['Integrations'], would_join_waitlist: 'maybe' },
    'one-1': { biggest_objection: 'None', other_objections: [], would_join_waitlist: 'yes' },
    'one-2': { biggest_objection: 'Trust in AI', other_objections: [], would_join_waitlist: 'yes' },
    'two-0': () => {
      throw new Error('HTTP 429: quota');
    },
    'two-2': { biggest_objection: 'Setup is slow', other_objections: [], would_join_waitlist: 'no' },
  },
};

/**
 * Pairing per segment, keyed by its first persona's first objection: P1 of `one` pairs B1-A1, then reuses B1 and
 * names a B9 it does not have; an unknown P7 is ignored; P2 (one-2) is left out.
 */
const PAIRING = {
  Price: {
    people: [
      { id: 'P1', same: [{ before: 'B1', after: 'A1' }, { before: 'B1', after: 'A2' }, { before: 'B9', after: 'A2' }] },
      { id: 'P7', same: [{ before: 'B1', after: 'A1' }] },
    ],
    gone_themes: ['Lock-in, says @octocat in #12'],
    kept_themes: ['Price'],
    new_themes: ['Integrations'],
  },
  'Setup time': { people: [{ id: 'P1', same: [{ before: 'B1', after: 'A1' }] }], gone_themes: ['Support'], kept_themes: ['Setup'], new_themes: [] },
};

function standIn() {
  const calls = [];
  const ask = async (a) => {
    calls.push(a);
    if (a.schema === SCHEMAS.personas) {
      const seg = /people for this market segment:\n(.*)\n/.exec(a.prompt)[1];
      return { data: { people: [0, 1, 2].map((i) => ({ name: `${seg}-${i}` })) } };
    }
    if (isAnswer(a)) {
      const side = a.prompt.includes('NEW PAGE') || a.images?.some((i) => i.data === Buffer.from('after-png').toString('base64')) ? 'after' : 'before';
      const answer = ANSWERS[side][JSON.parse(personaOf(a.prompt)).name];
      return { data: typeof answer === 'function' ? answer() : answer, tokens: { input: 10, cached: 0, output: 5 } };
    }
    if (a.schema === PAIRING_SCHEMA) {
      const people = JSON.parse(a.prompt.split('\n').pop());
      return { data: PAIRING[people[0].before[0].text], tokens: { input: 50, cached: 0, output: 20 } };
    }
    return { data: { overall: '', by_segment: [], cross_segment_objections: [], cross_segment_wishes: [], landing_page_gaps: [], questions_for_real_interviews: [], strongest_segment: '', weakest_segment: '' } };
  };
  return { ask, calls };
}

async function keptRun({ input = ['--text', 'old.md'], id = 'landing-1' } = {}) {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'old.md'), 'OLD PAGE');
  fs.writeFileSync(path.join(dir, 'new.md'), 'NEW PAGE');
  fs.writeFileSync(path.join(dir, 'before.png'), 'before-png');
  fs.writeFileSync(path.join(dir, 'after.png'), 'after-png');
  fs.writeFileSync(path.join(dir, 'segments.json'), JSON.stringify({ one: 'one', two: 'two' }));
  const model = standIn();
  const logs = [];
  const runs = path.join(dir, 'runs');
  const io = { settings: settings(), ask: model.ask, runsDir: runs, log: (s) => logs.push(s), err: (s) => logs.push(s) };
  const abs = input.map((x) => (/\.(md|png|gif)$/.test(x) ? path.join(dir, x) : x));
  const code = await panelMain([...abs, '--question', 'Would you try it?', '--about', 'the landing', '--segments', path.join(dir, 'segments.json'), '--per-segment', '3', '--run', id, '--panel-model', 'gemini-before'], io);
  return { dir, runs, io, code, logs, calls: model.calls, file: (f) => path.join(dir, f) };
}

test('#1864 a run is kept and listed; --compare re-asks its personas and counts gone, kept and new', async () => {
  const r = await keptRun();
  assert.equal(r.code, 0, r.logs.join('\n'));
  assert.ok(r.logs.includes(`kept: run landing-1 in ${path.join(r.runs, 'landing-1')}`), r.logs.join('\n'));
  const meta = JSON.parse(fs.readFileSync(path.join(r.runs, 'landing-1', 'run.json'), 'utf8'));
  assert.deepEqual([meta.id, meta.question, meta.models.panel, meta.input.text, meta.answers], ['landing-1', 'Would you try it?', 'gemini-before', r.file('old.md'), 5]);
  assert.match(meta.input.fingerprint, /^sha256:[0-9a-f]{64}$/);

  const listed = [];
  assert.equal(await compareMain(['--list'], { ...r.io, log: (s) => listed.push(s) }), 0);
  assert.deepEqual(listed.length, 1);
  assert.match(listed[0], /^landing-1 {2}\d{4}-\d\d-\d\d {2}the landing: 5 answers in 2 segments; read old\.md; "Synthetic panel: 5 LLM personas/);

  const logs = [];
  const out = r.file('cmp');
  const before = r.calls.length;
  const code = await compareMain(['--compare', 'landing-1', '--text', r.file('new.md'), '--out', out], { ...r.io, log: (s) => logs.push(s) });
  assert.equal(code, 0, logs.join('\n'));
  const calls = r.calls.slice(before);
  const asked = calls.filter((c) => isAnswer(c));
  const was = r.calls.slice(0, before).filter((c) => isAnswer(c) && !c.prompt.includes('two-1'));
  assert.deepEqual(asked.map((c) => personaOf(c.prompt)), was.map((c) => personaOf(c.prompt)), 'the same personas, word for word, and none whose answer failed before');
  assert.ok(asked.every((c) => c.model === 'gemini-before' && /\nWould you try it\? Answer that/.test(c.prompt) && c.prompt.includes('<<<\nNEW PAGE\n>>>')));
  const pairing = calls.filter((c) => c.schema === PAIRING_SCHEMA);
  assert.deepEqual(pairing.map((c) => c.model), [settings().get('marketSynthesisModel'), settings().get('marketSynthesisModel')]);
  assert.match(pairing[0].prompt, /"before":\[\{"id":"B1","text":"Price"\},\{"id":"B2","text":"Lock-in @octocat"\}\]/);
  assert.ok(pairing[0].prompt.includes('{"id":"P2","before":[{"id":"B1","text":"Security"}],"after":[]}'), 'an objection that went with no other left reaches the themes (#1993 C6)');

  const json = JSON.parse(fs.readFileSync(path.join(out, 'compare.json'), 'utf8'));
  assert.deepEqual(json.rows, [
    { segment: 'one', personas: 2, before: 3, after: 2, gone: 2, kept: 1, new: 1 },
    { segment: 'two', personas: 1, before: 2, after: 1, gone: 1, kept: 1, new: 0 },
  ]);
  assert.deepEqual(json.total, { personas: 3, before: 5, after: 3, gone: 3, kept: 2, new: 1 });
  assert.deepEqual(json.personas.find((p) => p.name === 'one-0').pairs, [[1, 1]]);
  assert.deepEqual(json.unpaired.map((p) => p.name), ['one-2']);

  const md = fs.readFileSync(path.join(out, 'compare.md'), 'utf8');
  assert.match(md, /^> ⚠️ \*\*Synthetic data, not verified\.\*\* The same 4 LLM personas of run `landing-1`/, 'every persona that answered again, the unpaired one too');
  assert.match(md, /^\| one \| 2 \| 3 \| 2 \| 1 \| 1 \| 2 \|$/m);
  assert.match(md, /^\| two \| 1 \| 2 \| 1 \| 1 \| 0 \| 1 \|$/m);
  assert.match(md, /^\| \*\*total\*\* \| \*\*3\*\* \| \*\*5\*\* \| \*\*3\*\* \| \*\*2\*\* \| \*\*1\*\* \| \*\*3\*\* \|$/m);
  assert.match(md, /^\| one \| 0 → 1 \| 1 → 1 \| 1 → 0 \|$/m, 'join recounted over the compared personas');
  assert.match(md, /^\| two \| 0 → 0 \| 1 → 0 \| 0 → 1 \|$/m);
  assert.match(md, /3 of 6 personas compared\. 1 had no answer in the run and was not asked again\. 1 call failed and is not counted/);
  assert.match(md, /1 persona has no pairing \(a failed call, or the model left it out\) and is in no column: one\/one-2\./);
  assert.ok(md.includes('- Gone: Lock-in, says @​octocat in #​12'), 'model words are quoted, mentions defused');
  assert.match(md, /answer of two\/two-0: HTTP 429: quota/);
  assert.match(md, /\*\*Before:\*\* old\.md \(`sha256:[0-9a-f]{12}…`\)\. \*\*After:\*\* new\.md/);
  assert.ok(!md.includes(r.dir), 'a file is named by its name, never its local path');
  assert.ok(logs.includes('one: gone 2, kept 1, new 1 (2 personas)') && logs.includes('total: gone 3, kept 2, new 1 (3 personas)'), logs.join('\n'));
});

test('#1864 an unknown run, an unchanged input and a taken run id are refused before any call', async () => {
  const r = await keptRun();
  const n = r.calls.length;
  const errs = [];
  const io = { ...r.io, err: (s) => errs.push(s), log: () => {} };
  assert.equal(await compareMain(['--compare', 'nope', '--text', r.file('new.md')], io), 1);
  assert.equal(await compareMain(['--compare', '../landing-1', '--text', r.file('new.md')], io), 1);
  assert.equal(await compareMain(['--compare', 'landing-1', '--text', r.file('old.md')], io), 1);
  assert.match(errs.join('\n'), /read this very input/);
  assert.equal(await compareMain(['--compare', 'landing-1'], io), 64);
  assert.equal(await panelMain(['--text', r.file('new.md'), '--question', 'Q?', '--run', 'landing-1'], io), 1);
  assert.equal(await panelMain(['--text', r.file('new.md'), '--question', 'Q?', '--run', '../x'], io), 64);
  assert.equal(r.calls.length, n);
  const empty = [];
  assert.equal(await compareMain(['--list'], { ...io, runsDir: path.join(r.dir, 'none'), log: (s) => empty.push(s) }), 0);
  assert.match(empty[0], /no kept runs/);
});

test('#1864 screenshots are accepted as the input, before and after', async () => {
  const r = await keptRun({ input: ['--image', 'before.png', '--image', 'before.png'], id: 'shots' });
  assert.equal(r.code, 0, r.logs.join('\n'));
  const answers = r.calls.filter((c) => isAnswer(c));
  const png = Buffer.from('before-png').toString('base64');
  assert.ok(answers.every((c) => c.images.length === 2 && c.images.every((i) => i.mimeType === 'image/png' && i.data === png)));
  assert.ok(answers[0].prompt.includes(`<<<\n${screenshotsNote(2)}\n>>>`));
  assert.ok(r.calls.filter((c) => !isAnswer(c)).every((c) => !c.images?.length), 'only the answers see the screenshots');
  assert.match(fs.readFileSync(path.join(r.runs, 'shots', 'method.md'), 'utf8'), /\| one persona \+ 2 screenshots \|/);

  const n = r.calls.length;
  const io = { ...r.io, log: () => {}, err: () => {} };
  assert.equal(await compareMain(['--compare', 'shots', '--image', r.file('before.png'), '--image', r.file('before.png')], io), 1, 'the same screenshots are the same input');
  fs.writeFileSync(r.file('shot.gif'), 'gif');
  await assert.rejects(compareMain(['--compare', 'shots', '--image', r.file('shot.gif')], io), /\.png, \.jpg, \.jpeg, \.webp/);
  assert.equal(r.calls.length, n);
  assert.equal(await compareMain(['--compare', 'shots', '--image', r.file('after.png'), '--out', r.file('cmp')], io), 0);
  const again = r.calls.slice(n).filter((c) => isAnswer(c));
  assert.ok(again.length && again.every((c) => c.images.length === 1 && c.images[0].data === Buffer.from('after-png').toString('base64')));
  assert.match(fs.readFileSync(r.file('cmp/compare.md'), 'utf8'), /\*\*After:\*\* after\.png/);

  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: '{}' }] }, finishReason: 'STOP' }] }) };
  };
  const ask = vertexAsk({ project: 'made-up-project', location: 'global', timeoutMs: 60_000, getToken: async () => 'token'.padEnd(24, 'x'), fetchImpl });
  await ask({ model: 'm', prompt: 'p', schema: SCHEMAS.answer, temperature: 1, images: [{ mimeType: 'image/png', data: png }] });
  assert.deepEqual(sent[0].contents[0].parts, [{ text: 'p' }, { inlineData: { mimeType: 'image/png', data: png } }]);
});

test('#1864 a compare asks by the answer template and schema the run kept', async () => {
  const r = await keptRun();
  const file = path.join(r.runs, 'landing-1', 'run.json');
  const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(meta.answer.template, fs.readFileSync(path.join(systemRoot(), 'market/prompts/answer.txt'), 'utf8').trimEnd());
  assert.deepEqual(meta.answer.schema, SCHEMAS.answer);
  const schema = { ...SCHEMAS.answer, description: 'kept' };
  fs.writeFileSync(file, JSON.stringify({ ...meta, answer: { template: `KEPT TEMPLATE\n{{persona}}\n${'{{about}} {{text}} {{question}}'}`, schema } }));
  const n = r.calls.length;
  const io = { ...r.io, log: () => {}, err: () => {} };
  await compareMain(['--compare', 'landing-1', '--text', r.file('new.md'), '--out', r.file('cmp')], io);
  const asked = r.calls.slice(n).filter((c) => c.prompt.startsWith('KEPT TEMPLATE\n'));
  assert.equal(asked.length, 5);
  assert.ok(asked.every((c) => c.schema.description === 'kept'));
  fs.writeFileSync(file, JSON.stringify({ ...meta, answer: undefined }));
  const errs = [];
  assert.equal(await compareMain(['--compare', 'landing-1', '--text', r.file('new.md')], { ...io, err: (s) => errs.push(s) }), 1);
  assert.match(errs.join('\n'), /no readable run\.json/);
});

test('#1864 pairs that do not hold count for nothing', () => {
  assert.deepEqual(validPairs([{ before: 'B2', after: 'A1' }, { before: 'B2', after: 'A2' }, { before: 'B0', after: 'A2' }, { before: 'B1', after: 'A3' }, { before: ' B1 ', after: 'A2' }, null], 2, 2), [
    [2, 1],
    [1, 2],
  ]);
  assert.deepEqual(objectionsOf({ biggest_objection: ' Price ', other_objections: ['price', 'N/A', '', 'Support', 7] }), ['Price', 'Support']);
  const t = tally([{ index: 0, segment: 'a', name: 'x', before: ['p'], after: [], joinBefore: 'no', joinAfter: 'yes' }], new Map(), ['a']);
  assert.deepEqual(t.total, { personas: 1, before: 1, after: 0, gone: 1, kept: 0, new: 0 });
});

test('#1864 textOf decodes HTML entities once', () => {
  assert.equal(textOf('<p>Ship&nbsp;it &mdash; now&#8212;or&#x2014;later &amp;lt; &hellip;</p><script>x</script>'), 'Ship it — now—or—later &lt; …');
  assert.equal(decodeEntities('&constructor; &toString; &#0; &#xD800; &unknown;'), '&constructor; &toString; &#0; &#xD800; &unknown;');
});

test("#1864 train-polish's market offer reads the kept runs and never blocks", () => {
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const skill = read(`${systemPrefix()}skills/train-polish/SKILL.md`);
  assert.equal(skill, read('.claude/skills/train-polish/SKILL.md'));
  const offer = skill.split('\n').filter((l) => l.includes('Compare with the market panel of'));
  assert.equal(offer.length, 1, 'one line');
  const usage = read(`${systemPrefix()}market/compare.mjs`).match(/const USAGE = '([^']+)'/)?.[1] ?? '';
  for (const flag of ['--list', '--compare', '--text', '--image', '--out']) {
    assert.ok(usage.includes(flag), flag);
  }
  assert.ok(offer[0].includes('`node rational-trains/market/compare.mjs --list`'));
  assert.ok(offer[0].includes('`node rational-trains/market/compare.mjs --compare <run>'));
  assert.match(offer[0], /never a gate/i);
  assert.match(offer[0], /no answer goes on/i);
  assert.match(offer[0], /the owner's yes/);
  assert.match(offer[0], /synthetic, unverified/);
});
