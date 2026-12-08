#!/usr/bin/env node
// @ts-check
// node rational-trains/market/compare.mjs --list | --compare <run> (--text <file|URL> | --image <png> ...) [--out <dir>]:
// a kept run's personas answer again; a model pairs objections by id, the script (never the model) counts gone/kept/new.
// Writes a synthetic, unverified Discussion comment; posts nothing. Exit 64 usage, 1 an error or nothing compared.
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from '../lib/files.mjs';
import {
  JOIN,
  RUN_ID,
  TEMPERATURE,
  answerPrompt,
  callLines,
  cliIO,
  fill,
  fingerprint,
  flags,
  inputWords,
  json,
  marketSettings,
  metered,
  modelFor,
  pool,
  quoted,
  readInput,
  recount,
  runIfMain,
  sourceLabel,
} from './panel.mjs';

const STR = { type: 'STRING' };
const LIST = { type: 'ARRAY', items: STR };
/** @param {Record<string, object>} properties */
const object = (properties) => ({ type: 'OBJECT', properties, required: Object.keys(properties) });
export const PAIRING_SCHEMA = Object.freeze(
  object({
    people: { type: 'ARRAY', items: object({ id: STR, same: { type: 'ARRAY', items: object({ before: STR, after: STR }) } }) },
    gone_themes: LIST,
    kept_themes: LIST,
    new_themes: LIST,
  }),
);

const PAIRING_PROMPT = `Below are {{n}} people from a SYNTHETIC panel (LLM personas). Each read {{about}} twice, before and after a change, and named their objections each time. For each person, pair an AFTER objection with a BEFORE objection only when both are the same concern by meaning, whatever the wording, even if it grew weaker or stronger. Use only the ids given, and each id at most once; leave out an objection with no partner. Return every person, with an empty "same" list when nothing pairs. Do not count anything. Then name, in a few words each, the themes of the objections that went away, that stayed and that appeared across these people.
{{people}}`;

const NONE = /^(none|n\/a|na|nothing|no objections?|-+)\.?$/i;

/** The biggest objection first; blanks, "none" and repeats dropped. @param {any} answer @returns {string[]} */
export function objectionsOf(answer) {
  const all = [answer?.biggest_objection, ...(Array.isArray(answer?.other_objections) ? answer.other_objections : [])];
  const seen = new Set();
  return all
    .map((x) => (typeof x === 'string' ? x.trim() : ''))
    .filter((x) => x && !NONE.test(x) && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()));
}

/**
 * Only pairs of existing ids, each used once, so kept never exceeds either side.
 * @param {unknown} same @param {number} before @param {number} after @returns {[number, number][]}
 */
export function validPairs(same, before, after) {
  const usedB = new Set();
  const usedA = new Set();
  /** @type {[number, number][]} */
  const out = [];
  for (const p of Array.isArray(same) ? same : []) {
    const b = /^B([1-9]\d*)$/.exec(String(p?.before ?? '').trim());
    const a = /^A([1-9]\d*)$/.exec(String(p?.after ?? '').trim());
    if (!a || !b) continue;
    const [i, j] = [Number(b[1]), Number(a[1])];
    if (i > before || j > after || usedB.has(i) || usedA.has(j)) continue;
    usedB.add(i);
    usedA.add(j);
    out.push([i, j]);
  }
  return out;
}

/**
 * @typedef {{ index: number, segment: string, name: string, before: string[], after: string[], joinBefore: unknown, joinAfter: unknown }} Compared
 * @typedef {Compared & { pairs: [number, number][], gone: number, kept: number, new: number }} Counted
 */

/**
 * A persona the pairing left out (`pairs` undefined) is in no column, and named.
 * @param {Compared[]} compared @param {Map<number, [number, number][]>} pairs @param {string[]} keys
 */
export function tally(compared, pairs, keys) {
  /** @type {Counted[]} */
  const counted = [];
  /** @type {Compared[]} */
  const unpaired = [];
  for (const c of compared) {
    const p = c.before.length && c.after.length ? pairs.get(c.index) : [];
    if (!p) unpaired.push(c);
    else counted.push({ ...c, pairs: p, kept: p.length, gone: c.before.length - p.length, new: c.after.length - p.length });
  }
  const zero = () => ({ personas: 0, before: 0, after: 0, gone: 0, kept: 0, new: 0 });
  /** @type {Map<string, ReturnType<typeof zero>>} */
  const rows = new Map(keys.map((k) => [k, zero()]));
  const total = zero();
  for (const c of counted) {
    const row = rows.get(c.segment) ?? rows.set(c.segment, zero()).get(c.segment);
    for (const r of [/** @type {ReturnType<typeof zero>} */ (row), total]) {
      r.personas++;
      r.before += c.before.length;
      r.after += c.after.length;
      r.gone += c.gone;
      r.kept += c.kept;
      r.new += c.new;
    }
  }
  const join = (/** @type {'joinBefore' | 'joinAfter'} */ side) =>
    recount(
      counted.map((c) => ({ segment: c.segment, would_join_waitlist: c[side] })),
      keys,
    );
  return { rows: [...rows].map(([segment, r]) => ({ segment, ...r })), total, joinBefore: join('joinBefore'), joinAfter: join('joinAfter'), counted, unpaired };
}

/** The runs panel.mjs kept, newest first. @param {string} dir @returns {any[]} */
function listRuns(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && RUN_ID.test(d.name))
    .flatMap((d) => {
      const meta = readJson(path.join(dir, d.name, 'run.json'));
      return meta?.id === d.name ? [meta] : [];
    })
    .sort((a, b) => String(b.created).localeCompare(String(a.created)));
}

/**
 * @param {string} dir @param {string} id
 * @returns {{ error: string, meta?: undefined } | { error: null, meta: any, personas: any[], answers: any[] }}
 */
function loadRun(dir, id) {
  const at = path.join(dir, id);
  if (!RUN_ID.test(id) || !fs.existsSync(path.join(at, 'run.json'))) return { error: `no kept run ${id} in ${dir} (compare.mjs --list names them)` };
  const [meta, personas, answers] = ['run.json', 'personas.json', 'answers.json'].map((f) => readJson(path.join(at, f)));
  if (!meta?.models || !meta?.input || typeof meta.answer?.template !== 'string' || !meta.answer?.schema || !Array.isArray(meta.segments) || !Array.isArray(personas) || !Array.isArray(answers) || !answers.length || !answers.every((a) => Number.isInteger(a?.persona_index))) {
    return { error: `run ${id} has no readable run.json, personas and answers to compare with` };
  }
  return { error: null, meta, personas, answers };
}

/**
 * Asked by the run's kept template and schema, never today's files; a failed call is named, never counted.
 * @param {{ meta: any, personas: any[], answers: any[], text: string, images?: import('./panel.mjs').Image[],
 *   synthesisModel: string, parallel: number, ask: import('./panel.mjs').AskFn, log?: (s: string) => void }} o
 */
async function runCompare({ meta, personas, answers, text, images = [], synthesisModel, parallel, ask, log = () => {} }) {
  const { tokens, call, failures } = metered(ask);
  const before = new Map(answers.map((a) => [a.persona_index, a]));
  const asked = personas.map((p, index) => ({ p, index })).filter(({ index }) => before.has(index));
  log(`market-compare: asking the ${asked.length} personas of run ${meta.id} again`);
  const replies = await pool(asked, parallel, ({ p: { segment, ...persona } }) =>
    call({ model: meta.models.panel, prompt: answerPrompt(meta.answer.template, { persona, about: meta.about, text, images, question: meta.question }), schema: meta.answer.schema, temperature: TEMPERATURE.panel, images }),
  );
  /** @type {any[]} */
  const after = [];
  /** @type {Compared[]} */
  const compared = [];
  replies.forEach((r, k) => {
    const { p, index } = asked[k];
    if (!r.ok) return void failures.push(`answer of ${p.segment}/${quoted(p.name)}: ${r.error}`);
    after.push({ ...r.value, segment: p.segment, persona: p.name, persona_index: index });
    const was = before.get(index);
    compared.push({ index, segment: p.segment, name: p.name, before: objectionsOf(was), after: objectionsOf(r.value), joinBefore: was.would_join_waitlist, joinAfter: r.value?.would_join_waitlist });
  });
  const keys = meta.segments.map((/** @type {{ key: string }} */ s) => s.key);
  const bySegment = keys.map((/** @type {string} */ key) => compared.filter((c) => c.segment === key && (c.before.length || c.after.length)));
  log(`market-compare: ${compared.length} answered again; pairing their objections in ${bySegment.filter((g) => g.length).length} segments`);
  const paired = await pool(bySegment, parallel, async (group) => {
    if (!group.length) return null;
    const people = group.map((c, k) => ({ id: `P${k + 1}`, before: c.before.map((t, i) => ({ id: `B${i + 1}`, text: t })), after: c.after.map((t, i) => ({ id: `A${i + 1}`, text: t })) }));
    return call({ model: synthesisModel, prompt: fill(PAIRING_PROMPT, { n: group.length, about: meta.about, people: JSON.stringify(people) }), schema: PAIRING_SCHEMA, temperature: TEMPERATURE.synthesis });
  });
  /** @type {Map<number, [number, number][]>} */
  const pairs = new Map();
  /** @type {Record<string, { gone: string[], kept: string[], new: string[] }>} */
  const themes = {};
  paired.forEach((r, s) => {
    const group = bySegment[s];
    if (!r.ok) return void failures.push(`the pairing of ${keys[s]}: ${r.error}`);
    if (!r.value) return;
    const ids = new Map(group.map((c, k) => [`P${k + 1}`, c]));
    for (const person of Array.isArray(r.value.people) ? r.value.people : []) {
      const c = ids.get(String(person?.id ?? '').trim());
      if (c && !pairs.has(c.index)) pairs.set(c.index, validPairs(person.same, c.before.length, c.after.length));
    }
    const list = (/** @type {unknown} */ x) => (Array.isArray(x) ? x.map(quoted).filter(Boolean) : []);
    themes[keys[s]] = { gone: list(r.value.gone_themes), kept: list(r.value.kept_themes), new: list(r.value.new_themes) };
  });
  const counts = tally(compared, pairs, keys);
  return { after, counts, themes, failures, notAsked: personas.length - asked.length, raw: paired.map((r, s) => ({ segment: keys[s], ...r })), tokens };
}

const cell = (/** @type {unknown} */ s) => quoted(s).replace(/\|/g, '\\|');
const short = (/** @type {string} */ f) => `\`${String(f).slice(0, 19)}…\``;
/** @param {{ text: string | null, images: string[] }} input */
const named = (input) => [...(input.text ? [input.text] : []), ...(input.images ?? [])].map((s) => cell(sourceLabel(s))).join(', ');

/**
 * The synthetic line comes first.
 * @param {{ meta: any, input: { text: string | null, images: string[], fingerprint: string }, result: Awaited<ReturnType<typeof runCompare>>,
 *   synthesisModel: string, location: string, parallel: number }} o
 */
function renderComparison({ meta, input, result, synthesisModel, location, parallel }) {
  const { counts, themes, failures, notAsked, tokens } = result;
  const t = counts.total;
  const unpaired = counts.unpaired.map((c) => `${c.segment}/${c.name}`);
  const flow = (/** @type {any} */ b, /** @type {any} */ a, /** @type {string} */ k) => `${b[k]} → ${a[k]}`;
  const joinRows = counts.joinBefore.rows.map((b, i) => [b.segment, b, counts.joinAfter.rows[i]]);
  const out = [
    `> ⚠️ **Synthetic data, not verified.** The same ${result.after.length} LLM personas of run \`${cell(meta.id)}\` read ${quoted(meta.about)} again, after a change, and answered the same question. It shows which of their objections went away, stayed or appeared; it does **not** measure demand. **Nothing here goes on a public page** until real people confirm it.`,
    '',
    `**The question, as before:** ${quoted(meta.question)}`,
    '',
    `**Before:** ${named(meta.input)} (${short(meta.input.fingerprint)}). **After:** ${named(input)} (${short(input.fingerprint)}).`,
    '',
    '## Objections, before and after (counted by script)',
    '',
    '| segment | personas | objections before | gone | kept | new | objections after |',
    '|---|---|---|---|---|---|---|',
    ...counts.rows.map((r) => `| ${cell(r.segment)} | ${r.personas} | ${r.before} | ${r.gone} | ${r.kept} | ${r.new} | ${r.after} |`),
    `| **total** | **${t.personas}** | **${t.before}** | **${t.gone}** | **${t.kept}** | **${t.new}** | **${t.after}** |`,
    '',
    '## Would they join, before → after (recounted by script)',
    '',
    '| segment | yes | maybe | no |',
    '|---|---|---|---|',
    ...joinRows.map(([s, b, a]) => `| ${cell(s)} | ${JOIN.map((k) => flow(b, a, k)).join(' | ')} |`),
    `| **total** | ${JOIN.map((k) => `**${flow(counts.joinBefore.total, counts.joinAfter.total, k)}**`).join(' | ')} |`,
    '',
    [
      `${t.personas} of ${meta.personas} personas compared.`,
      notAsked ? `${notAsked} had no answer in the run and ${notAsked === 1 ? 'was' : 'were'} not asked again.` : '',
      failures.length ? `${failures.length} call${failures.length === 1 ? '' : 's'} failed and ${failures.length === 1 ? 'is' : 'are'} not counted (the method names them).` : '',
      unpaired.length ? `${unpaired.length} persona${unpaired.length === 1 ? ' has' : 's have'} no pairing (a failed call, or the model left ${unpaired.length === 1 ? 'it' : 'them'} out) and ${unpaired.length === 1 ? 'is' : 'are'} in no column: ${unpaired.map(cell).join(', ')}.` : '',
    ]
      .filter(Boolean)
      .join(' '),
    '',
    "## What went away, stayed and appeared (the pairing model's words)",
  ];
  for (const r of counts.rows) {
    const th = themes[r.segment];
    if (!th) continue;
    const line = (/** @type {string[]} */ xs) => (xs.length ? xs.join('; ') : '(none)');
    out.push('', `**${cell(r.segment)}**`, '', `- Gone: ${line(th.gone)}`, `- Kept: ${line(th.kept)}`, `- New: ${line(th.new)}`);
  }
  out.push(
    '',
    '## Caveats',
    '',
    '- The same personas, question and model on both sides, so sampling alone moves some objections: a small count either way is noise.',
    '- Pairs are a model reading meaning; every count is the script over those pairs, and an objection left unpaired counts as gone before and new after.',
    '',
    '<details><summary>Method</summary>',
    '',
    '| step | model | input | output |',
    '|---|---|---|---|',
    `| 1. answers again | \`${cell(meta.models.panel)}\` (the run's), temperature ${TEMPERATURE.panel.toFixed(1)} | each kept persona + ${inputWords(Boolean(input.text), input.images.length)}, the run's answer prompt | one structured answer each |`,
    `| 2. pairing | \`${cell(synthesisModel)}\`, temperature ${TEMPERATURE.synthesis.toFixed(1)} | per segment, each persona's objections before and after, numbered by the script | pairs of ids, themes |`,
    '| 3. count | a script | the valid pairs | gone, kept, new; yes/maybe/no before and after |',
    '',
    ...callLines({ tokens, location, parallel, failures }),
    '',
    '**Pairing** (per segment):',
    '',
    '```text',
    fill(PAIRING_PROMPT, { n: '<N>', about: meta.about, people: '<each persona as { id, before: [{ id, text }], after: [{ id, text }] }>' }),
    '```',
    '',
    '</details>',
  );
  return `${out.join('\n')}\n`;
}

const USAGE = 'usage: node rational-trains/market/compare.mjs --list | --compare <run> (--text <file|URL> | --image <screenshot> ...) [--out <dir>]';

/** @param {string[]} argv @param {import('./panel.mjs').CliIO} [io] */
export async function main(argv, io = {}) {
  const { settings, ask, read, runsDir, now, log, err } = cliIO(io);
  const v = flags(argv, { list: { type: 'boolean' }, compare: { type: 'string' }, text: { type: 'string' }, image: { type: 'string', multiple: true }, out: { type: 'string' } }, USAGE, err);
  if (!v) return 64;
  if (v.list && !v.compare) {
    const runs = listRuns(runsDir);
    if (!runs.length) log(`market-compare: no kept runs in ${runsDir}`);
    for (const r of runs) log(`${r.id}  ${String(r.created).slice(0, 10)}  ${quoted(r.about)}: ${r.answers} answers in ${r.segments?.length} segments; read ${named(r.input)}; "${quoted(r.title)}"`);
    return 0;
  }
  if (!v.compare || (!v.text && !v.image?.length)) {
    err(USAGE);
    return 64;
  }
  const run = loadRun(runsDir, v.compare);
  if (run.error !== null) {
    err(`market-compare: ${run.error}`);
    return 1;
  }
  const s = marketSettings(settings);
  const input = await readInput(v, s.maxTextChars, read);
  if (input.error !== null) {
    err(`market-compare: ${input.error}`);
    return 1;
  }
  const print = fingerprint({ text: input.text, images: input.images });
  if (print === run.meta.input?.fingerprint) {
    err(`market-compare: run ${run.meta.id} read this very input (${print.slice(0, 19)}…): nothing changed to compare`);
    return 1;
  }
  const result = await runCompare({ ...run, text: input.text, images: input.images, synthesisModel: s.models.synthesis, parallel: s.parallel, ask: modelFor(ask, s), log });
  const inputMeta = { ...input.sources, fingerprint: print };
  const out = path.resolve(v.out ?? path.join(runsDir, run.meta.id, `compare-${now().toISOString().replace(/[:.]/g, '-')}`));
  fs.mkdirSync(out, { recursive: true });
  const { counted, unpaired, ...counts } = result.counts;
  const files = {
    'compare.md': renderComparison({ meta: run.meta, input: inputMeta, result, synthesisModel: s.models.synthesis, location: s.location, parallel: s.parallel }),
    'compare.json': json({ run: run.meta.id, input: inputMeta, ...counts, personas: counted, unpaired, failures: result.failures, themes: result.themes, tokens: result.tokens }),
    'answers.after.json': json(result.after),
    'pairing.json': json(result.raw),
  };
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(out, name), body);
  for (const r of [...counts.rows, { segment: 'total', ...counts.total }]) log(`${r.segment}: gone ${r.gone}, kept ${r.kept}, new ${r.new} (${r.personas} personas)`);
  log(`market-compare: ${counts.total.personas} personas compared, ${result.failures.length} failed calls; written to ${out}`);
  return counts.total.personas ? 0 : 1;
}

await runIfMain(import.meta.url, 'market-compare', main);
