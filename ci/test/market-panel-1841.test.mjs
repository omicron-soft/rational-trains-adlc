// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fill, JOIN, loadPrompts, main, quoted, recount, renderDiscussion, renderMethod, runPanel, SCHEMAS, segmentsOf, TOKEN_REUSE_MS, vertexAsk } from '../../market/panel.mjs';
import { loadSettings } from '../../lib/settings.mjs';

const made = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-panel-'));
  made.push(dir);
  return dir;
};
after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const settings = () => loadSettings({ env: {}, root: null, localDir: null });
const PER = 4;

// A stand-in model: PER + 1 personas per segment (one more than asked), each persona's join decided by its index, one
// answer that fails, and a synthesis that miscounts.
function standIn() {
  const calls = [];
  const ask = async ({ model, prompt, schema, temperature }) => {
    calls.push({ model, schema, temperature, prompt });
    if (schema === SCHEMAS.personas) {
      const seg = /people for this market segment:\n(.*)\n/.exec(prompt)[1].slice(0, 6);
      return { data: { people: Array.from({ length: PER + 1 }, (_, i) => ({ name: `${seg}-${i}` })) }, tokens: { input: 10, cached: 0, output: 5 } };
    }
    if (schema === SCHEMAS.answer) {
      const name = JSON.parse(/\n(\{.*\})\n/.exec(prompt)[1]).name;
      const i = Number(name.split('-').pop());
      if (name === 'Hobbyi-3') throw new Error('HTTP 503: overloaded');
      return { data: { segment: 'elsewhere', would_join_waitlist: ['yes', 'maybe', 'maybe', 'no'][i], quote: `@octocat see #12 (${name})` }, tokens: { input: 100, cached: 20, output: 30 } };
    }
    return {
      data: {
        overall: 'Interested, not convinced. Ping @someone about #42.',
        by_segment: [{ segment: 'one', yes: 9, maybe: 0, no: 0, summary: '' }],
        cross_segment_objections: [{ theme: 'Lock-in | cost', how_often: 'most' }],
        cross_segment_wishes: [],
        landing_page_gaps: ['No price.'],
        questions_for_real_interviews: ['What would you pay?'],
        strongest_segment: 'one',
        weakest_segment: 'two',
      },
      tokens: { input: 1000, cached: 0, output: 300 },
    };
  };
  return { ask, calls };
}

async function run(extra = []) {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'text.md'), 'A page about a factory. {{question}} stays as written.');
  fs.writeFileSync(path.join(dir, 'segments.json'), JSON.stringify({ one: 'Hobbyist builders.', two: 'Enterprise | security leads.' }));
  const model = standIn();
  const out = path.join(dir, 'out');
  const logs = [];
  const code = await main(['--text', path.join(dir, 'text.md'), '--question', 'Would you try it?', '--segments', path.join(dir, 'segments.json'), '--per-segment', String(PER), '--out', out, ...extra], {
    settings: settings(),
    ask: model.ask,
    runsDir: path.join(dir, 'runs'),
    log: (s) => logs.push(s),
    err: (s) => logs.push(s),
  });
  const read = (f) => fs.readFileSync(path.join(out, f), 'utf8');
  return { code, out, read, logs, calls: model.calls };
}

test('#1841 the posted counts are the recount of the answers, not the synthesis', async () => {
  const r = await run();
  assert.equal(r.code, 0, r.logs.join('\n'));
  const answers = JSON.parse(r.read('answers.json'));
  assert.equal(answers.length, 2 * PER - 1, 'PER personas a segment, one answer failed');
  const expected = Object.fromEntries(['one', 'two'].map((s) => [s, JOIN.map((k) => answers.filter((a) => a.segment === s && a.would_join_waitlist === k).length)]));
  assert.deepEqual(expected, { one: [1, 2, 0], two: [1, 2, 1] });
  const body = r.read('discussion.md');
  const rows = Object.fromEntries([...body.matchAll(/^\| (one|two) \| (\d+) \| (\d+) \| (\d+) \|$/gm)].map((m) => [m[1], m.slice(2).map(Number)]));
  assert.deepEqual(rows, expected, 'the table is the answers, field by field');
  assert.match(body, /^\| \*\*total\*\* \| \*\*2\*\* \| \*\*4\*\* \| \*\*1\*\* \|$/m);
  assert.deepEqual(JSON.parse(r.read('recount.json')).total, { yes: 2, maybe: 4, no: 1, other: 0, answers: 7 });
  assert.match(body, /^> ⚠️ \*\*Synthetic data, not verified\.\*\*/, 'the synthetic line comes first');
  assert.match(body, /7 of 8 personas answered\. 1 call failed and is not counted/);
  assert.match(body, /own counts differ from the answers in 2 segments \(one, two\)/);
  assert.doesNotMatch(body, /\| 9 \|/, "the synthesis' count is nowhere in the table");
  assert.doesNotMatch(body, /elsewhere/, "an answer's own segment field never moves it");
  assert.match(r.read('method.md'), /answer of one\/Hobbyi-3: HTTP 503: overloaded/);
  assert.match(r.logs.join('\n'), /^title: Synthetic panel: 7 LLM personas read this text \(unverified, not for a public page\)$/m);
});

test('#1841 each step asks its model, from the settings, and the text is read as written', async () => {
  const r = await run();
  const s = settings();
  const by = (schema) => r.calls.filter((c) => c.schema === schema);
  assert.equal(by(SCHEMAS.personas).length, 2);
  assert.equal(by(SCHEMAS.answer).length, 2 * PER);
  assert.equal(by(SCHEMAS.synthesis).length, 1);
  for (const c of [...by(SCHEMAS.personas), ...by(SCHEMAS.answer)]) assert.deepEqual([c.model, c.temperature], [s.get('marketPanelModel'), 1]);
  assert.deepEqual([by(SCHEMAS.synthesis)[0].model, by(SCHEMAS.synthesis)[0].temperature], [s.get('marketSynthesisModel'), 0.4]);
  assert.match(by(SCHEMAS.answer)[0].prompt, /<<<\nA page about a factory\. \{\{question\}\} stays as written\.\n>>>\n\nWould you try it\? Answer that/);
  assert.match(by(SCHEMAS.synthesis)[0].prompt, /^Below are 7 answers from a SYNTHETIC panel/);
  const other = await run(['--panel-model', 'gemini-x', '--synthesis-model', 'gemini-y']);
  assert.ok(other.calls.every((c) => c.model === (c.schema === SCHEMAS.synthesis ? 'gemini-y' : 'gemini-x')));
});

test('#1841 the panel settings resolve to the first run\'s method', () => {
  const s = settings();
  assert.deepEqual(
    ['marketPanelModel', 'marketSynthesisModel', 'marketLocation', 'marketParallel', 'marketTimeoutSeconds', 'marketMaxTextChars'].map((k) => s.get(k)),
    ['gemini-3-flash-preview', 'gemini-4-argon', 'global', '10', '600', '60000'],
  );
  assert.equal(loadSettings({ env: { RT_MARKET_PANEL_MODEL: 'claude-x' }, root: null, localDir: null }).get('marketPanelModel'), 'claude-x');
  assert.throws(() => loadSettings({ env: { RT_MARKET_PARALLEL: '0' }, root: null, localDir: null }).get('marketParallel'), /RT_MARKET_PARALLEL/);
});

test("#1841 the prompts are #1840's, word for word", () => {
  const p = loadPrompts();
  assert.equal(
    fill(p.personas, { count: 25, segment: '<segment description>', skeptics: 5 }),
    'Create 25 realistic, DIVERSE people for this market segment:\n<segment description>\n\nVary country (mostly EU and US, some elsewhere), company size within the segment, seniority, temperament (enthusiast, pragmatist, skeptic, burned by AI before, budget-constrained), and trust in AI agents. Include at least 5 skeptics. Be concrete: real-sounding tools, budgets in money per month, specific pains. No famous people.',
  );
  assert.equal(
    fill(p.answer, { persona: '<persona as JSON>', about: "this product's landing page", text: '<landing page text>', question: 'The waitlist asks: "What would you hand the factory first?"' }),
    'You are this person. Stay fully in character; answer as they would, honestly, including indifference or rejection.\n<persona as JSON>\n\nYou just read this product\'s landing page:\n<<<\n<landing page text>\n>>>\n\nThe waitlist asks: "What would you hand the factory first?" Answer that, then give your honest reaction. "quote" is one or two sentences in your own voice, as you would say it to a friend.',
  );
  assert.equal(
    fill(p.synthesis, { n: '<N>', about: 'the landing page of "Rational Delivery / Rational Trains", an autonomous AI software factory', answers: '<all answers as JSON>' }),
    'Below are <N> answers from a SYNTHETIC panel (LLM personas) to the landing page of "Rational Delivery / Rational Trains", an autonomous AI software factory. Synthesize them. Count yes/maybe/no per segment exactly from the data. Group objections and wishes by meaning, say how often each appears. Be critical; do not flatter the product. "questions_for_real_interviews": 8-10 questions to ask REAL waitlist people, aimed at what the synthetic panel cannot settle.\n<all answers as JSON>',
  );
  assert.deepEqual(Object.keys(SCHEMAS.answer.properties), ['first_thing_to_hand', 'why', 'would_join_waitlist', 'biggest_objection', 'other_objections', 'missing_or_unclear', 'wishes', 'willing_to_pay_per_month', 'what_would_convince_me', 'quote']);
  assert.equal(segmentsOf('software-buyers').length, 9);
});

test('#1841 fill is one pass and strict; quoted defuses mentions and references', () => {
  assert.equal(fill('{{a}} {{b}}', { a: '{{b}}', b: 'x' }), '{{b}} x');
  assert.throws(() => fill('{{a}} {{c}}', { a: 1 }), /\{\{c\}\} has no value/);
  assert.equal(quoted('hi @octocat,\n see #12'), 'hi @​octocat, see #​12');
  assert.deepEqual(recount([{ segment: 'a', would_join_waitlist: 'sure' }], ['a', 'b']).rows, [
    { segment: 'a', yes: 0, maybe: 0, no: 0, other: 1, answers: 1 },
    { segment: 'b', yes: 0, maybe: 0, no: 0, other: 0, answers: 0 },
  ]);
});

test('#1841 vertexAsk sends the schema and the temperature, and reuses its token for half an hour', async () => {
  const sent = [];
  let tokens = 0;
  let clock = 1_000;
  const fetchImpl = async (url, init) => {
    sent.push({ url, init });
    const json = { candidates: [{ content: { parts: [{ text: '{"ok":true}' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 7, totalTokenCount: 9 } };
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(json) };
  };
  const ask = vertexAsk({ project: 'made-up-project', location: 'global', timeoutMs: 60_000, getToken: async () => `token-${++tokens}`.padEnd(24, 'x'), fetchImpl, now: () => clock });
  const one = () => ask({ model: 'gemini-3-flash-preview', prompt: 'p', schema: SCHEMAS.answer, temperature: 1 });
  const got = await Promise.all([1, 2].map(one));
  assert.deepEqual(got[0].data, { ok: true });
  assert.equal(tokens, 1);
  clock += TOKEN_REUSE_MS + 1;
  await one();
  assert.equal(tokens, 2, 'a token older than TOKEN_REUSE_MS is asked for again');
  assert.equal(sent[0].url, 'https://aiplatform.googleapis.com/v1/projects/made-up-project/locations/global/publishers/google/models/gemini-3-flash-preview:generateContent');
  const body = JSON.parse(sent[0].init.body);
  assert.deepEqual(body.generationConfig, { temperature: 1, responseMimeType: 'application/json', responseSchema: SCHEMAS.answer });
  assert.match(sent[1].init.headers.Authorization, /^Bearer token-1x+$/);
});

test('#1841 the CLI refuses a missing question and a text over the cap before any call', async () => {
  const dir = tmp();
  const text = path.join(dir, 't.md');
  fs.writeFileSync(text, 'x'.repeat(200));
  let asked = 0;
  const io = { settings: loadSettings({ env: { RT_MARKET_MAX_TEXT_CHARS: '100' }, root: null, localDir: null }), ask: async () => ++asked, log: () => {}, err: () => {} };
  assert.equal(await main(['--text', text], io), 64);
  assert.equal(await main(['--text', text, '--question', 'Q?'], io), 1);
  assert.equal(asked, 0);
});

test('#1841 a short persona list is said, not hidden', async () => {
  const ask = async ({ schema }) => ({ data: schema === SCHEMAS.personas ? { people: [{ name: 'a' }, { name: 'b' }] } : schema === SCHEMAS.answer ? { would_join_waitlist: 'yes' } : null });
  const segments = [{ key: 'one', description: 'One.' }];
  const models = { panel: 'p', synthesis: 's' };
  const r = await runPanel({ text: 't', question: 'Q?', about: 'this text', segments, perSegment: 3, models, parallel: 2, ask });
  assert.deepEqual([r.short, r.asked, r.personas.length], [['one 2 of 3'], 3, 2]);
  const body = renderDiscussion({ about: 'this text', question: 'Q?', counts: r.counts, synthesis: null, failures: r.failures, short: r.short, asked: r.asked }).body;
  assert.match(body, /2 of 3 personas answered\. The model made fewer personas than asked in 1 segment: one 2 of 3\./);
  const method = renderMethod({ about: 'this text', question: 'Q?', segments, perSegment: 3, models, location: 'global', parallel: 2, tokens: r.tokens, failures: r.failures, made: r.personas.length });
  assert.match(method, /3 per segment, 1 segments = 3 asked, 2 made \|/);
});
