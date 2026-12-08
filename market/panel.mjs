#!/usr/bin/env node
// @ts-check
// node rational-trains/market/panel.mjs (--text <file|URL> | --image <png> ...) --question "<q>" [options in USAGE]:
// a synthetic LLM persona panel, kept in ~/.rational-trains/market/<run>/; writes a Discussion body and its method.
// Yes/maybe/no are recounted from the answers, never the synthesis model's (it miscounts). Exit 64 usage.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { accessToken, callVertex, nodeFetch, vertexUrl } from '../cloud-reviewer/lib/direct.mjs';
import { config } from '../lib/config.mjs';
import { isMainModule, loadSettings } from '../lib/settings.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PROMPTS_DIR = path.join(here, 'prompts');
export const JOIN = Object.freeze(['yes', 'maybe', 'no']);
const DEFAULT_PRESET = 'software-buyers';
const DEFAULT_PER_SEGMENT = 25;
export const TEMPERATURE = Object.freeze({ panel: 1.0, synthesis: 0.4 });
export const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const defaultRunsDir = () => path.join(os.homedir(), '.rational-trains', 'market');
const IMAGE_TYPES = Object.freeze({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' });
// Vertex refuses a request over 20 MB, and base64 makes 15 MB of images 20.
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

const STR = { type: 'STRING' };
const INT = { type: 'INTEGER' };
const LIST = { type: 'ARRAY', items: STR };
/** @param {Record<string, object>} properties */
const object = (properties) => ({ type: 'OBJECT', properties, required: Object.keys(properties) });
const THEMES = { type: 'ARRAY', items: object({ theme: STR, how_often: STR }) };
export const SCHEMAS = Object.freeze({
  personas: object({
    people: {
      type: 'ARRAY',
      items: object({ name: STR, country: STR, role: STR, background: STR, current_tools: STR, pains: STR, budget: STR, ai_trust: STR, temperament: STR }),
    },
  }),
  answer: object({
    first_thing_to_hand: STR,
    why: STR,
    would_join_waitlist: { type: 'STRING', enum: [...JOIN] },
    biggest_objection: STR,
    other_objections: LIST,
    missing_or_unclear: LIST,
    wishes: LIST,
    willing_to_pay_per_month: STR,
    what_would_convince_me: STR,
    quote: STR,
  }),
  synthesis: object({
    overall: STR,
    by_segment: { type: 'ARRAY', items: object({ segment: STR, yes: INT, maybe: INT, no: INT, summary: STR }) },
    cross_segment_objections: THEMES,
    cross_segment_wishes: THEMES,
    landing_page_gaps: LIST,
    questions_for_real_interviews: LIST,
    strongest_segment: STR,
    weakest_segment: STR,
  }),
});

/**
 * One pass, so a value holding `{{x}}` (the text read) is never expanded; a placeholder with no value throws.
 * @param {string} template @param {Record<string, string | number>} values
 */
export function fill(template, values) {
  return template.replace(/\{\{(\w+)\}\}/g, (_, name) => {
    if (!Object.hasOwn(values, name)) throw new Error(`the prompt's {{${name}}} has no value`);
    return String(values[name]);
  });
}

/** @param {string} [dir] */
export const loadPrompts = (dir = PROMPTS_DIR) => ({
  personas: fs.readFileSync(path.join(dir, 'personas.txt'), 'utf8').trimEnd(),
  answer: fs.readFileSync(path.join(dir, 'answer.txt'), 'utf8').trimEnd(),
  synthesis: fs.readFileSync(path.join(dir, 'synthesis.txt'), 'utf8').trimEnd(),
});

/** The RT_MARKET_* settings, for panel.mjs and compare.mjs alike. @param {ReturnType<typeof loadSettings>} settings */
export function marketSettings(settings) {
  const want = (/** @type {string} */ key) => /** @type {string} */ (settings.get(key));
  return {
    models: { panel: want('marketPanelModel'), synthesis: want('marketSynthesisModel') },
    location: want('marketLocation'),
    parallel: Number(want('marketParallel')),
    timeoutMs: Number(want('marketTimeoutSeconds')) * 1000,
    maxTextChars: Number(want('marketMaxTextChars')),
  };
}

/** A preset's name or a JSON file of { key: description }. @param {string} spec @returns {{ key: string, description: string }[]} */
export function segmentsOf(spec, dir = PROMPTS_DIR) {
  const preset = path.join(dir, 'segments', `${spec}.json`);
  const file = /^[a-z0-9-]{1,40}$/.test(spec) && fs.existsSync(preset) ? preset : spec;
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  const segments = Object.entries(parsed ?? {}).map(([key, description]) => ({ key, description }));
  const bad = segments.find((s) => !/^[a-z0-9-]{1,40}$/.test(s.key) || typeof s.description !== 'string' || !s.description.trim());
  if (!segments.length || bad) throw new Error(`${file}: segments are a JSON object of { "key": "description" }, keys of a-z, 0-9 and -${bad ? `; refused: ${JSON.stringify(bad.key)}` : ''}`);
  return segments;
}

/**
 * Yes/maybe/no per segment from the answers' own field; `other` is in no column.
 * @param {{ segment: string, would_join_waitlist?: unknown }[]} answers @param {string[]} keys
 */
export function recount(answers, keys) {
  const zero = () => ({ yes: 0, maybe: 0, no: 0, other: 0, answers: 0 });
  /** @type {Map<string, ReturnType<typeof zero>>} */
  const rows = new Map(keys.map((k) => [k, zero()]));
  const total = zero();
  for (const a of answers) {
    const row = rows.get(a.segment) ?? rows.set(a.segment, zero()).get(a.segment);
    const v = /** @type {string} */ (a.would_join_waitlist);
    const col = JOIN.includes(v) ? /** @type {'yes' | 'maybe' | 'no'} */ (v) : 'other';
    for (const r of [/** @type {ReturnType<typeof zero>} */ (row), total]) {
      r[col]++;
      r.answers++;
    }
  }
  return { rows: [...rows].map(([segment, r]) => ({ segment, ...r })), total };
}

/** A segment missing from the synthesis is a mismatch too. @param {any} synthesis @param {ReturnType<typeof recount>} counts */
function mismatches(synthesis, counts) {
  const said = new Map((synthesis?.by_segment ?? []).map((/** @type {any} */ s) => [s?.segment, s]));
  return counts.rows.filter((r) => JOIN.some((k) => Number(said.get(r.segment)?.[k]) !== r[/** @type {'yes'} */ (k)])).map((r) => r.segment);
}

/** Model output made safe to quote on GitHub: one line, no @mention, no #N reference. @param {unknown} s */
export const quoted = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .replace(/@(?=[\w-])/g, '@​')
    .replace(/#(?=\d)/g, '#​')
    .trim();
const cell = (/** @type {unknown} */ s) => quoted(s).replace(/\|/g, '\\|');

/**
 * Settled results in the items' order, at most `limit` at once.
 * @template T, R @param {T[]} items @param {number} limit @param {(item: T) => Promise<R>} fn
 * @returns {Promise<({ ok: true, value: R, error?: undefined } | { ok: false, error: string, value?: undefined })[]>}
 */
export async function pool(items, limit, fn) {
  /** @type {any[]} */
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) {
      out[i] = await fn(items[i]).then(
        (value) => ({ ok: true, value }),
        (e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 300) }),
      );
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

/**
 * @typedef {{ mimeType: string, data: string }} Image  base64 data
 * @typedef {{ model: string, prompt: string, schema: object, temperature: number, images?: Image[] }} Ask
 * @typedef {(ask: Ask) => Promise<{ data: any, tokens?: { input: number, cached: number, output: number } | null }>} AskFn
 */

/** @param {AskFn} ask */
export function metered(ask) {
  const tokens = { input: 0, output: 0, calls: 0 };
  /** @type {string[]} */
  const failures = [];
  /** @param {Ask} a */
  const call = async (a) => {
    tokens.calls++;
    const r = await ask(a);
    tokens.input += (r.tokens?.input ?? 0) + (r.tokens?.cached ?? 0);
    tokens.output += r.tokens?.output ?? 0;
    return r.data;
  };
  return { tokens, call, failures };
}

/**
 * @param {{ tokens: { input: number, output: number, calls: number }, location: string, parallel: number, failures: string[] }} r
 */
export const callLines = ({ tokens, location, parallel, failures }) => [
  `- **Calls:** ${tokens.calls} on Vertex (\`${location}\`), ${parallel} in parallel; ~${tokens.input.toLocaleString('en')} input and ~${tokens.output.toLocaleString('en')} output tokens.`,
  ...(failures.length ? [`- **Failed calls, not counted:** ${failures.map(cell).join('; ')}`] : []),
];

/**
 * Null when they do not parse, the reason and the usage printed.
 * @param {string[]} argv @param {import('node:util').ParseArgsConfig['options']} options @param {string} usage @param {(s: string) => void} err
 */
export function flags(argv, options, usage, err) {
  try {
    return /** @type {any} */ (parseArgs({ args: argv, options }).values);
  } catch (e) {
    err(`${/** @type {Error} */ (e).message}\n${usage}`);
    return null;
  }
}

/** @param {AskFn | undefined} ask @param {ReturnType<typeof marketSettings>} s @returns {AskFn} */
export const modelFor = (ask, s) => ask ?? vertexAsk({ project: /** @type {string} */ (config().project), location: s.location, timeoutMs: s.timeoutMs, getToken: () => accessToken(), fetchImpl: nodeFetch });

/** An exception exits 1. @param {string} url @param {string} name @param {(argv: string[]) => Promise<number>} main */
export async function runIfMain(url, name, main) {
  if (!isMainModule(url)) return;
  process.exitCode = await main(process.argv.slice(2)).catch((e) => {
    console.error(`${name}: ${e?.message ?? e}`);
    return 1;
  });
}

/** The text read when the input is screenshots only. @param {number} n */
export const screenshotsNote = (n) => `[${n} screenshot${n === 1 ? '' : 's'}, attached to this message in order]`;

/**
 * @param {string} template  compare.mjs passes the one the run kept
 * @param {{ persona: object, about: string, text: string, images?: Image[], question: string }} o
 */
export const answerPrompt = (template, { persona, about, text, images = [], question }) =>
  fill(template, { persona: JSON.stringify(persona), about, text: text || screenshotsNote(images.length), question });

/**
 * A failed call is a named failure, never a count.
 * @param {{ text: string, images?: Image[], question: string, about: string, segments: { key: string, description: string }[],
 *   perSegment: number, models: { panel: string, synthesis: string }, parallel: number, ask: AskFn,
 *   prompts?: ReturnType<typeof loadPrompts>, log?: (s: string) => void }} o
 */
export async function runPanel({ text, images = [], question, about, segments, perSegment, models, parallel, ask, prompts = loadPrompts(), log = () => {} }) {
  const { tokens, call, failures } = metered(ask);
  const skeptics = Math.max(1, Math.round(perSegment / 5));
  const made = await pool(segments, parallel, (s) =>
    call({ model: models.panel, prompt: fill(prompts.personas, { count: perSegment, segment: s.description, skeptics }), schema: SCHEMAS.personas, temperature: TEMPERATURE.panel }),
  );
  /** @type {string[]} */
  const short = [];
  const personas = segments.flatMap((s, i) => {
    const r = made[i];
    if (!r.ok) failures.push(`personas of ${s.key}: ${r.error}`);
    const people = r.ok && Array.isArray(r.value?.people) ? r.value.people.slice(0, perSegment) : [];
    if (r.ok && people.length < perSegment) short.push(`${s.key} ${people.length} of ${perSegment}`);
    return people.map((/** @type {any} */ p) => ({ ...p, segment: s.key }));
  });
  log(`market-panel: ${personas.length} personas in ${segments.length} segments; asking each`);
  const replies = await pool(personas, parallel, ({ segment, ...p }) =>
    call({ model: models.panel, prompt: answerPrompt(prompts.answer, { persona: p, about, text, images, question }), schema: SCHEMAS.answer, temperature: TEMPERATURE.panel, images }),
  );
  /** @type {any[]} */
  const answers = [];
  replies.forEach((r, i) =>
    r.ok
      ? answers.push({ ...r.value, segment: personas[i].segment, persona: personas[i].name, persona_index: i })
      : failures.push(`answer of ${personas[i].segment}/${quoted(personas[i].name)}: ${r.error}`),
  );
  const counts = recount(answers, segments.map((s) => s.key));
  log(`market-panel: ${answers.length} answers; the synthesis`);
  const forSynthesis = answers.map(({ persona, persona_index, ...a }) => a);
  let synthesis = null;
  if (answers.length) {
    const [r] = await pool([forSynthesis], 1, (all) =>
      call({ model: models.synthesis, prompt: fill(prompts.synthesis, { n: all.length, about, answers: JSON.stringify(all) }), schema: SCHEMAS.synthesis, temperature: TEMPERATURE.synthesis }),
    );
    if (r.ok) synthesis = r.value;
    else failures.push(`the synthesis: ${r.error}`);
  }
  return { personas, answers, counts, synthesis, failures, short, asked: segments.length * perSegment, tokens };
}

/** @param {any[] | undefined} items @param {(x: any) => string} line */
const list = (items, line) => (items?.length ? items.map(line).join('\n') : '- (none)');

/**
 * The synthetic line comes first; `short` names the segments with fewer personas made than asked.
 * @param {{ about: string, question: string, counts: ReturnType<typeof recount>, synthesis: any, failures: string[], short?: string[], asked: number }} r
 */
export function renderDiscussion({ about, question, counts, synthesis, failures, short = [], asked }) {
  const t = counts.total;
  const off = synthesis ? mismatches(synthesis, counts) : [];
  const out = [
    `> ⚠️ **Synthetic data, not verified.** ${t.answers} LLM personas reacting to ${quoted(about)}. It finds blind spots and gives us questions to ask; it does **not** measure demand. **Nothing here goes on a public page** until real people confirm it.`,
    '',
    `**The question:** ${quoted(question)}`,
    '',
    '## Would they join (recounted by script)',
    '',
    '| segment | yes | maybe | no |',
    '|---|---|---|---|',
    ...counts.rows.map((r) => `| ${cell(r.segment)} | ${r.yes} | ${r.maybe} | ${r.no} |`),
    `| **total** | **${t.yes}** | **${t.maybe}** | **${t.no}** |`,
    '',
    `${t.answers} of ${asked} personas answered${t.other ? `; ${t.other} answered none of yes, maybe or no and are in no column` : ''}.${failures.length ? ` ${failures.length} call${failures.length === 1 ? '' : 's'} failed and ${failures.length === 1 ? 'is' : 'are'} not counted (the method comment names them).` : ''}${short.length ? ` The model made fewer personas than asked in ${short.length} segment${short.length === 1 ? '' : 's'}: ${short.map(cell).join(', ')}.` : ''}`,
    ...(off.length ? ['', `The synthesis model's own counts differ from the answers in ${off.length} segment${off.length === 1 ? '' : 's'} (${off.map(cell).join(', ')}): every count here is the script's, and its "how often" words are rough orders of magnitude.`] : []),
  ];
  if (!synthesis) out.push('', 'The synthesis did not run: the counts above stand alone.');
  else {
    out.push('', '## Overall', '', quoted(synthesis.overall));
    out.push('', '## Recurring objections', '', list(synthesis.cross_segment_objections, (o) => `- ${quoted(o?.theme)} (${quoted(o?.how_often)})`));
    out.push('', '## What they wished for', '', list(synthesis.cross_segment_wishes, (o) => `- ${quoted(o?.theme)} (${quoted(o?.how_often)})`));
    out.push('', '## Gaps in the text (to verify, not to act on yet)', '', list(synthesis.landing_page_gaps, (g) => `- ${quoted(g)}`));
    out.push('', '## Questions for real interviews', '', list(synthesis.questions_for_real_interviews, (q) => `1. ${quoted(q)}`));
    out.push('', `Strongest segment, as the synthesis reads it: ${quoted(synthesis.strongest_segment)}. Weakest: ${quoted(synthesis.weakest_segment)}.`);
  }
  out.push('', '## Caveats', '', "- Personas reflect the model's picture of these markets, not the markets: they over-agree and cannot say who will pay.", '- One run, one prompt, one model family per step.');
  return { title: `Synthetic panel: ${t.answers} LLM personas read ${quoted(about)} (unverified, not for a public page)`, body: `${out.join('\n')}\n` };
}

/**
 * @param {{ about: string, question: string, segments: { key: string, description: string }[], perSegment: number,
 *   models: { panel: string, synthesis: string }, location: string, parallel: number,
 *   tokens: { input: number, output: number, calls: number }, failures: string[], made?: number, input?: string, prompts?: ReturnType<typeof loadPrompts> }} r
 */
export function renderMethod({ about, question, segments, perSegment, models, location, parallel, tokens, failures, made, input = 'the text', prompts = loadPrompts() }) {
  const n = segments.length * perSegment;
  const got = made ?? n;
  const fields = (/** @type {any} */ s, of = '') => `Schema${of}: \`${Object.keys(s.properties).join(', ')}\`.`;
  const fence = (/** @type {string} */ s) => ['```text', s, '```'].join('\n');
  return `${[
    '> 🟡 **The method behind the panel above**, its prompts word for word. Counts come from a script over the answers, never from the synthesis model.',
    '',
    '## Method',
    '',
    '| step | model | input | output |',
    '|---|---|---|---|',
    `| 1. personas | \`${models.panel}\`, temperature ${TEMPERATURE.panel.toFixed(1)} | a segment description | ${perSegment} per segment, ${segments.length} segments = ${n} asked${got === n ? '' : `, ${got} made`} |`,
    `| 2. answers | \`${models.panel}\`, temperature ${TEMPERATURE.panel.toFixed(1)} | one persona + ${input} | one structured answer each (JSON schema) |`,
    `| 3. synthesis | \`${models.synthesis}\`, temperature ${TEMPERATURE.synthesis.toFixed(1)} | all answers | grouped objections and wishes, gaps, interview questions |`,
    '| 4. recount | a script | the answers | yes/maybe/no per segment: the counts in the post |',
    '',
    ...callLines({ tokens, location, parallel, failures }),
    '',
    '## Segments',
    '',
    '| key | description given to the model |',
    '|---|---|',
    ...segments.map((s) => `| ${cell(s.key)} | ${cell(s.description)} |`),
    '',
    '## The prompts, word for word',
    '',
    '**Personas** (per segment):',
    '',
    fence(fill(prompts.personas, { count: perSegment, segment: '<segment description>', skeptics: Math.max(1, Math.round(perSegment / 5)) })),
    '',
    fields(SCHEMAS.personas.properties.people.items, ' (each of `people`)'),
    '',
    '**Answer** (per persona):',
    '',
    fence(fill(prompts.answer, { persona: '<persona as JSON>', about, text: '<the text>', question })),
    '',
    fields(SCHEMAS.answer),
    '',
    '**Synthesis** (once):',
    '',
    fence(fill(prompts.synthesis, { n: '<N>', about, answers: '<all answers as JSON>' })),
    '',
    fields(SCHEMAS.synthesis),
  ].join('\n')}\n`;
}

/**
 * The token is asked again after TOKEN_REUSE_MS, inside the hour a gcloud access token lives.
 * @param {{ project: string, location: string, timeoutMs: number, getToken: () => Promise<string>, fetchImpl: any, now?: () => number }} o
 * @returns {AskFn}
 */
export function vertexAsk({ project, location, timeoutMs, getToken, fetchImpl, now = Date.now }) {
  /** @type {Promise<string> | undefined} */
  let token;
  let since = 0;
  return async ({ model, prompt, schema, temperature, images }) => {
    if (!token || now() - since > TOKEN_REUSE_MS) [token, since] = [getToken(), now()];
    const parts = [{ text: prompt }, ...(images ?? []).map((i) => ({ inlineData: { mimeType: i.mimeType, data: i.data } }))];
    const body = { contents: [{ role: 'user', parts }], generationConfig: { temperature, responseMimeType: 'application/json', responseSchema: schema } };
    const out = await callVertex({ url: vertexUrl({ project, location, model }), token: await token, body, fetchImpl, timeoutMs, retries: 2 });
    if (out.error) throw new Error(out.error);
    if (!out.answer) throw new Error(`no answer (${out.blocked ?? out.finish ?? 'empty'})`);
    return { data: JSON.parse(out.answer), tokens: out.tokens };
  };
}

export const TOKEN_REUSE_MS = 30 * 60_000;

/** @type {Readonly<Record<string, string>>} */
const ENTITIES = Object.freeze({ nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", mdash: '—', ndash: '–', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', middot: '·', bull: '•', copy: '©', reg: '®', trade: '™', euro: '€', pound: '£', times: '×', minus: '−', rarr: '→', larr: '←' });

/** One pass, so `&amp;lt;` stays `&lt;`; an unknown name is kept. @param {string} s */
export const decodeEntities = (s) =>
  s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z][a-z0-9]{1,31});/gi, (whole, ref) => {
    if (ref[0] !== '#') return Object.hasOwn(ENTITIES, ref) ? ENTITIES[ref] : whole;
    const code = /^#x/i.test(ref) ? parseInt(ref.slice(2), 16) : Number(ref.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });

/** @param {string} html */
export const textOf = (html) =>
  decodeEntities(html.replace(/<(script|style|svg|noscript)\b[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();

/** @param {string} source  a file or an http(s) address */
async function readSource(source) {
  if (!/^https?:\/\//.test(source)) return fs.readFileSync(source, 'utf8');
  const res = await fetch(source, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${source}: HTTP ${res.status}`);
  return textOf(await res.text());
}

/**
 * Throws before any call on a type outside IMAGE_TYPES or more than MAX_IMAGE_BYTES together.
 * @param {string[]} files @returns {(Image & { file: string, bytes: Buffer })[]}
 */
function readImages(files) {
  const images = files.map((file) => {
    const mimeType = IMAGE_TYPES[/** @type {keyof typeof IMAGE_TYPES} */ (path.extname(file).toLowerCase())];
    if (!mimeType) throw new Error(`${file}: a screenshot is one of ${Object.keys(IMAGE_TYPES).join(', ')}`);
    const bytes = fs.readFileSync(file);
    return { file, mimeType, bytes, data: bytes.toString('base64') };
  });
  const total = images.reduce((n, i) => n + i.bytes.length, 0);
  if (total > MAX_IMAGE_BYTES) throw new Error(`the screenshots are ${total.toLocaleString('en')} bytes together; at most ${MAX_IMAGE_BYTES.toLocaleString('en')} go in one request`);
  return images;
}

/** @param {{ text: string, images?: { bytes: Buffer }[] }} input */
export function fingerprint({ text, images = [] }) {
  const h = createHash('sha256').update(`text\0${text.length}\0`).update(text);
  for (const i of images) h.update(`\0image\0${i.bytes.length}\0`).update(i.bytes);
  return `sha256:${h.digest('hex')}`;
}

/** A file by its name only, so a post shows no local path. @param {string} source */
export const sourceLabel = (source) => (/^https?:\/\//.test(source) ? source : path.basename(source));

/** @param {boolean} text @param {number} images */
export const inputWords = (text, images) =>
  [text ? 'the text' : '', images ? `${images} screenshot${images === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');

/**
 * Read and checked before any call; an error is the message to print.
 * @param {{ text?: string, image?: string[] }} v @param {number} cap @param {(source: string) => Promise<string>} read
 * @returns {Promise<{ error: string, text?: undefined, images?: undefined, sources?: undefined } | { error: null, text: string, images: ReturnType<typeof readImages>, sources: { text: string | null, images: string[] } }>}
 */
export async function readInput(v, cap, read) {
  const files = v.image ?? [];
  const text = v.text ? (await read(v.text)).trim() : '';
  if (v.text && (!text || text.length > cap)) return { error: `the text is ${text.length.toLocaleString('en')} characters; it must be 1 to ${cap.toLocaleString('en')} (RT_MARKET_MAX_TEXT_CHARS): each of the panel's calls carries it whole` };
  const images = readImages(files);
  return { error: null, text, images, sources: { text: v.text ?? null, images: files } };
}

/** @param {unknown} x */
export const json = (x) => `${JSON.stringify(x, null, 2)}\n`;

/**
 * @typedef {{ settings?: ReturnType<typeof loadSettings>, ask?: AskFn, read?: (source: string) => Promise<string>, runsDir?: string,
 *   now?: () => Date, log?: (s: string) => void, err?: (s: string) => void }} CliIO  a test's stand-ins for the world
 */

/** @param {CliIO} io */
export const cliIO = ({ settings = loadSettings(), ask, read = readSource, runsDir = defaultRunsDir(), now = () => new Date(), log = console.log, err = console.error }) => ({ settings, ask, read, runsDir, now, log, err });

const USAGE = 'usage: node rational-trains/market/panel.mjs (--text <file|URL> | --image <screenshot> ...) --question "<question>" [--about "<what was read>"] [--segments <preset|file.json>] [--per-segment N] [--run <id>] [--out <dir>] [--panel-model M] [--synthesis-model M]';

/** A run id already kept is refused before any call. @param {string[]} argv @param {CliIO} [io] */
export async function main(argv, io = {}) {
  const { settings, ask, read, runsDir, now, log, err } = cliIO(io);
  const v = flags(argv, { text: { type: 'string' }, image: { type: 'string', multiple: true }, question: { type: 'string' }, about: { type: 'string', default: 'this text' }, segments: { type: 'string', default: DEFAULT_PRESET }, 'per-segment': { type: 'string', default: String(DEFAULT_PER_SEGMENT) }, run: { type: 'string' }, out: { type: 'string' }, 'panel-model': { type: 'string' }, 'synthesis-model': { type: 'string' } }, USAGE, err);
  if (!v) return 64;
  const perSegment = Number(v['per-segment']);
  const created = now().toISOString();
  const id = v.run ?? created.replace(/[:.]/g, '-');
  if ((!v.text && !v.image?.length) || !v.question?.trim() || !Number.isInteger(perSegment) || perSegment < 1 || perSegment > 100 || !RUN_ID.test(id)) {
    err(USAGE);
    return 64;
  }
  const keep = path.join(runsDir, id);
  if (fs.existsSync(keep)) {
    err(`market-panel: run ${id} is already kept in ${keep}; name another with --run`);
    return 1;
  }
  const s = marketSettings(settings);
  const models = { panel: v['panel-model'] ?? s.models.panel, synthesis: v['synthesis-model'] ?? s.models.synthesis };
  const input = await readInput(v, s.maxTextChars, read);
  if (input.error !== null) {
    err(`market-panel: ${input.error}`);
    return 1;
  }
  const { text, images } = input;
  const segments = segmentsOf(v.segments);
  const prompts = loadPrompts();
  const run = await runPanel({ text, images, question: v.question, about: v.about, segments, perSegment, models, parallel: s.parallel, ask: modelFor(ask, s), prompts, log });
  const discussion = renderDiscussion({ about: v.about, question: v.question, counts: run.counts, synthesis: run.synthesis, failures: run.failures, short: run.short, asked: run.asked });
  const answer = { template: prompts.answer, schema: SCHEMAS.answer };
  const meta = { id, created, about: v.about, question: v.question, segments, perSegment, models, answer, input: { ...input.sources, fingerprint: fingerprint({ text, images }) }, title: discussion.title, personas: run.personas.length, answers: run.answers.length };
  const files = {
    'run.json': json(meta),
    'personas.json': json(run.personas),
    'answers.json': json(run.answers),
    'synthesis.json': json(run.synthesis),
    'recount.json': json(run.counts),
    'discussion.md': discussion.body,
    'method.md': renderMethod({ about: v.about, question: v.question, segments, perSegment, models, location: s.location, parallel: s.parallel, tokens: run.tokens, failures: run.failures, made: run.personas.length, input: inputWords(Boolean(text), images.length), prompts }),
  };
  for (const dir of new Set([keep, ...(v.out ? [path.resolve(v.out)] : [])])) {
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  }
  log(`market-panel: ${run.counts.total.answers} answers, ${run.failures.length} failed calls; written to ${v.out ? path.resolve(v.out) : keep}`);
  log(`kept: run ${id} in ${keep}`);
  log(`title: ${discussion.title}`);
  return run.counts.total.answers ? 0 : 1;
}

await runIfMain(import.meta.url, 'market-panel', main);
