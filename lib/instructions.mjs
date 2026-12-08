// @ts-check
// node rational-trains/lib/instructions.mjs --tokens [root]: what each role's start costs, per file.
// A missing import is an error here, because Claude Code skips it silently.
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { NONE, parseEnvLines, PRODUCT_FILE, SYSTEM_FILE } from './settings.mjs';
import { FACTORY_REPO, productRoot, systemPrefix } from './system-root.mjs';

// Claude Code's own limit.
const MAX_DEPTH = 5;

// Read on demand, never imported by CLAUDE.md.
export const INSTRUCTIONS = `${systemPrefix()}instructions`;
export const CONCERNS = Object.freeze(['trains', 'reviews', 'release', 'roadmap', 'cloud-tests', 'migrations', 'todo']);
/** @param {string} concern */
export const instructionFile = (concern) => `${INSTRUCTIONS}/${concern}.md`;

// The update installs the to-do rule's pointer from this release on: #1294
export const TODO_RULE_SINCE = '0.7.33';
const TODO_RULE = 'rational-trains/instructions/todo.md';
export const TODO_POINTER = `Every session reads [\`${TODO_RULE}\`](${TODO_RULE}), the to-do rule, before it ends or writes the to-do list: reconcile, then write (${FACTORY_REPO}#1294).`;

/**
 * The root files that make every session read the to-do rule: AGENTS.md's pointer, and CLAUDE.md's import of AGENTS.md;
 * only the files that change, each as its whole new text, every existing line kept.
 * @param {(rel: string) => string | null} read null for a file that is not there
 * @param {boolean} [oneFile] CLAUDE.md and AGENTS.md are one file (a link): the pointer alone, never an import of itself
 * @returns {Record<string, string>}
 */
export function todoRuleFiles(read, oneFile = false) {
  /** @type {Record<string, string>} */
  const out = {};
  const after = (/** @type {string | null} */ text, /** @type {string} */ line) => (text ? `${text.replace(/\n*$/, '\n')}\n${line}\n` : `${line}\n`);
  const agents = read('AGENTS.md');
  if (!agents?.includes(TODO_RULE)) out['AGENTS.md'] = after(agents, TODO_POINTER);
  const claude = read('CLAUDE.md');
  if (!oneFile && !importsOf(claude ?? '').some((name) => path.posix.normalize(name) === 'AGENTS.md')) out['CLAUDE.md'] = after(claude, '@AGENTS.md');
  return out;
}

/**
 * #1397: which of `files` the product's commits cannot carry: one its git ignores, and CLAUDE.md, whose @AGENTS.md would
 * import an ignored AGENTS.md. @param {string[]} files @param {(paths: string[]) => string[]} ignores @returns {string[]}
 */
export function uncarried(files, ignores) {
  const ignored = ignores([...files, 'AGENTS.md']);
  return ignored.includes('AGENTS.md') ? [...ignored, 'CLAUDE.md'] : ignored;
}

/** todoRuleFiles for the checkout at `root`, read from its files. @param {string} root @returns {Record<string, string>} */
export function todoRuleFilesAt(root) {
  const real = (/** @type {string} */ rel) => (fs.existsSync(path.join(root, rel)) ? fs.realpathSync(path.join(root, rel)) : null);
  const agents = real('AGENTS.md');
  return todoRuleFiles((rel) => (real(rel) ? fs.readFileSync(path.join(root, rel), 'utf8') : null), agents !== null && agents === real('CLAUDE.md'));
}

// The update writes the direction's drafts and pointer from this release on: #1578
export const DIRECTION_SINCE = '0.7.40';
/** The pointer's own words: a line holding them is the pointer, replaced when the places move, removed when both are none. */
const DIRECTION_MARK = `${FACTORY_REPO}#1578`;
const PRODUCT_DRAFT = "# Product\n\nA draft, for the owner to write and approve: what exists, where it is going, and who it is for. No task lists here: the mid-term goals live in the to-do list's own section, the short-term items beside them.\n\n## What exists\n\n## Where it is going\n\n## Who it is for\n";
const PRINCIPLES_DRAFT = '# Principles\n\nA draft, for the owner to write and approve: why the work is done this way. It changes rarely; where `AGENTS.md` disagrees with it, `AGENTS.md` is fixed.\n\n## The principles\n';
export const DIRECTION_DOCS = Object.freeze([
  { name: 'product', key: 'productDoc', variable: 'RT_PRODUCT_DOC', says: 'the direction', draft: PRODUCT_DRAFT },
  { name: 'principles', key: 'principlesDoc', variable: 'RT_PRINCIPLES_DOC', says: 'the principles', draft: PRINCIPLES_DRAFT },
]);

/** @typedef {{ product: string | null, principles: string | null }} Places null: that document is none */

/** The places a deployment's settings give, none as null. @param {{ get: (key: string) => unknown }} settings @returns {Places} */
export function directionPlaces(settings) {
  const at = (/** @type {string} */ key) => {
    const v = settings.get(key);
    return typeof v === 'string' && v && v !== 'none' ? v : null;
  };
  return { product: at('productDoc'), principles: at('principlesDoc') };
}

/** AGENTS.md's line naming the documents there are; null where both are none. @param {Places} places */
export function directionPointer(places) {
  const link = (/** @type {string | null} */ at) => (at ? `[\`${at}\`](${at})` : null);
  const [product, principles] = [link(places.product), link(places.principles)];
  if (!product && !principles) return null;
  const named = [product && `the product's direction is ${product}`, principles && `its principles ${principles}`].filter(Boolean).join(' and ');
  return `${named.charAt(0).toUpperCase()}${named.slice(1)}: the to-do step and \`train-groom\` check every item and car against ${product && principles ? 'both' : 'it'} as well as the to-do list, and a conflict is one question to the owner (${DIRECTION_MARK}).`;
}

/**
 * The drafts of the documents that are not there, and AGENTS.md's pointer where it names them not; only the files that change.
 * @param {(rel: string) => string | null} read null for a file that is not there @param {Places} places @returns {Record<string, string>}
 */
export function directionFiles(read, places) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const d of DIRECTION_DOCS) {
    const at = places[/** @type {keyof Places} */ (d.name)];
    if (at && read(at) == null) out[at] = d.draft;
  }
  const agents = withPointer(read('AGENTS.md'), places);
  if (agents != null) out['AGENTS.md'] = agents;
  return out;
}

/** AGENTS.md's new text: its pointer line replaced, taken out, or added below its own lines; null where it says this already. @param {string | null} agents @param {Places} places */
function withPointer(agents, places) {
  const pointer = directionPointer(places);
  const lines = agents?.split('\n') ?? [];
  const at = lines.findIndex((l) => l.includes(DIRECTION_MARK));
  if (at >= 0) {
    if (lines[at] === pointer) return null;
    const from = at > 0 && !lines[at - 1].trim() ? at - 1 : at;
    if (pointer) lines[at] = pointer;
    else lines.splice(from, at - from + 1);
    return lines.join('\n');
  }
  const named = [places.product, places.principles].filter((p) => p != null);
  if (!pointer || named.every((p) => agents?.includes(p))) return null;
  return agents ? `${agents.replace(/\n*$/, '\n')}\n${pointer}\n` : `${pointer}\n`;
}

/** @param {string} root @param {string} rel */
const readAt = (root, rel) => (fs.existsSync(path.join(root, rel)) ? fs.readFileSync(path.join(root, rel), 'utf8') : null);

/** directionFiles for the checkout at `root`. @param {string} root @param {Places} places */
export const directionFilesAt = (root, places) => directionFiles((rel) => readAt(root, rel), places);

/** The places the system's defaults' text and the product file's give, the product's last; read without the loader. @param {string | null} defaults @param {string | null} product @returns {Places} */
export function placesOf(defaults, product) {
  const value = (/** @type {string} */ name) => {
    const set = [[defaults, SYSTEM_FILE], [product, PRODUCT_FILE]].flatMap(([text, file]) => parseEnvLines(text ?? '', String(file), { quote: false }).findLast((l) => l.name === name)?.value || []);
    const v = set.at(-1);
    return v && v !== NONE ? v : null;
  };
  return { product: value('RT_PRODUCT_DOC'), principles: value('RT_PRINCIPLES_DOC') };
}

/** placesOf for the checkout at `root`, as bootstrap and the update read it before the loader can. @param {string} root */
export const placesAt = (root) => placesOf(fs.readFileSync(SYSTEM_FILE, 'utf8'), readAt(root, PRODUCT_FILE));

/** The first copy's entry files (#1294, #1578): the to-do rule's pointer, then the direction's drafts and pointer over it. @param {string} root */
export function entryFilesAt(root) {
  const todo = todoRuleFilesAt(root);
  return { ...todo, ...directionFiles((rel) => todo[rel] ?? readAt(root, rel), placesAt(root)) };
}

/**
 * Each document as its readers report it: read (its headings and text), missing, unreadable, or none; never an empty read.
 * @param {string} root @param {Places} places
 */
export function readDirection(root, places) {
  return DIRECTION_DOCS.map(({ name, variable, says }) => {
    const at = places[/** @type {keyof Places} */ (name)];
    const of = { name, variable, says, path: at };
    if (!at) return { ...of, state: 'none', why: `${variable} is none: no document is kept for ${says}`, headings: [], text: null };
    let text;
    try {
      text = fs.readFileSync(path.join(root, at), 'utf8');
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error).code;
      if (code === 'ENOENT') return { ...of, state: 'missing', why: `${at} is not there: the wizard's deployment step writes a draft`, headings: [], text: null };
      return { ...of, state: 'unreadable', why: `${at} was not read: ${code ?? String(error)}`, headings: [], text: null };
    }
    const headings = [...text.matchAll(/^(#{1,3})\s+(.+?)\s*#*\s*$/gm)].map((m) => ({ level: m[1].length, text: m[2] }));
    return { ...of, state: 'read', why: null, headings, text };
  });
}

// At the root a text names the files without the folder too, as the code writes them there.
const NAMED = new RegExp(`(?:rational-trains\\/${systemPrefix() ? '' : '|(?<![\\w./-])'})instructions\\/([A-Za-z0-9_-]+\\.md)\\b`, 'g');

/** The instruction files a text names, as repository paths, each once, in order. @param {string} text @returns {string[]} */
export const namedInstructions = (text) => [...new Set([...String(text).matchAll(NAMED)].map((m) => `${INSTRUCTIONS}/${m[1]}`))];

/** `@`-imports, as written; none inside a code span or a fenced block. @param {string} text @returns {string[]} */
export function importsOf(text) {
  /** @type {string[]} */
  const out = [];
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const bare = line.replace(/`[^`]*`/g, ' ');
    for (const m of bare.matchAll(/(?:^|\s)@([^\s]+)/g)) out.push(m[1]);
  }
  return out;
}

/** Every [text](target) that is not a web address or a bare #anchor. @param {string} text @returns {string[]} */
export const linksOf = (text) =>
  [...text.matchAll(/\[[^\]\n]*\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((t) => !/^[a-z]+:\/\//.test(t) && !t.startsWith('#'));

/** A session's entry file: the product's CLAUDE.md, else AGENTS.md, which the system's own repository starts from (#1978). @param {string} root */
export const entryOf = (root) => (fs.existsSync(path.join(root, 'CLAUDE.md')) ? 'CLAUDE.md' : 'AGENTS.md');

/**
 * The entry file and everything it imports, depth first, each once; `links` are relative to the repository root.
 * @param {string} root
 * @param {string} [entry]
 * @returns {{ files: { file: string, text: string, depth: number }[], text: string, links: string[] }}
 */
export function loadInstructions(root, entry = entryOf(root)) {
  /** @type {{ file: string, text: string, depth: number }[]} */
  const files = [];
  const seen = new Set();
  /** @param {string} file @param {number} depth */
  const visit = (file, depth) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    files.push({ file, text, depth });
    for (const name of importsOf(text)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), name));
      if (target.startsWith('../') || path.posix.isAbsolute(target)) throw new Error(`${file} imports @${name}, outside the repository`);
      if (!fs.existsSync(path.join(root, target))) throw new Error(`${file} imports @${name}, which does not exist: Claude Code would skip it without a word`);
      if (depth + 1 > MAX_DEPTH) throw new Error(`${file} imports @${name} ${depth + 1} hops from ${entry}: Claude Code stops at ${MAX_DEPTH}`);
      visit(target, depth + 1);
    }
  };
  visit(entry, 0);
  return { files, text: files.map((f) => f.text).join('\n'), links: linksFrom(files) };
}

/** @param {{ file: string, text: string }[]} files */
const linksFrom = (files) =>
  files.flatMap(({ file, text }) =>
    linksOf(text).map((target) => {
      const [p, anchor] = target.split('#');
      const at = path.posix.normalize(p.startsWith('/') ? p.slice(1) : path.posix.join(path.posix.dirname(file), p));
      return anchor ? `${at}#${anchor}` : at;
    }),
  );

/**
 * Read on top of CLAUDE.md expanded; `dispatch.mjs` builds the conductor's start prompt from this list.
 * @type {Readonly<Record<string, { says: string, reads: readonly string[] }>>}
 */
export const SETS = Object.freeze({
  app: { says: 'a session on an app-only task', reads: Object.freeze([]) },
  conductor: { says: "a conductor's start (the train issue it reads comes on top)", reads: Object.freeze(CONCERNS.map(instructionFile)) },
});

/**
 * CLAUDE.md expanded, then the set's own files whole and unexpanded: a file read on demand never expands its imports.
 * @param {string} root
 * @param {string} name a key of SETS
 * @returns {{ files: { file: string, text: string, depth: number }[], text: string, links: string[] }}
 */
export function loadInstructionSet(root, name) {
  const set = SETS[name];
  if (!set) throw new Error(`no instruction set "${name}": ${Object.keys(SETS).join(', ')}`);
  const files = [...loadInstructions(root).files];
  for (const file of set.reads) {
    if (files.some((f) => f.file === file)) continue;
    if (!fs.existsSync(path.join(root, file))) throw new Error(`the ${name} set reads ${file}, which does not exist`);
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const imports = importsOf(text);
    if (imports.length) throw new Error(`${file} imports @${imports[0]}: a file read on demand is read as written, so the rules behind it would never load`);
    files.push({ file, text, depth: 0 });
  }
  return { files, text: files.map((f) => f.text).join('\n'), links: linksFrom(files) };
}

/** @param {string} root @param {string} name a key of SETS @returns {{ file: string, bytes: number }[]} */
export function loadSet(root, name) {
  return loadInstructionSet(root, name).files.map(({ file }) => ({ file, bytes: fs.statSync(path.join(root, file)).size }));
}

/** The lines `--tokens` prints. @param {string} root @param {(text: string) => number} estimate @returns {string[]} */
export function tokenLines(root, estimate) {
  const out = [];
  for (const [name, set] of Object.entries(SETS)) {
    const files = loadSet(root, name).map((f) => ({ ...f, tokens: estimate(fs.readFileSync(path.join(root, f.file), 'utf8')) }));
    const sum = (/** @type {'bytes' | 'tokens'} */ k) => files.reduce((a, f) => a + f[k], 0).toLocaleString('en');
    out.push(`${name}: ${sum('bytes')} bytes, ~${sum('tokens')} tokens: ${set.says}`);
    for (const f of files) out.push(`  ${f.file}: ${f.bytes.toLocaleString('en')} bytes, ~${f.tokens.toLocaleString('en')} tokens`);
  }
  return out;
}

if (isMain(import.meta.url) && process.argv.includes('--tokens')) {
  const root = path.resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) ?? productRoot());
  // Imported only here, so the tests that read rules load none of it.
  const { estimateTokens } = await import('../cloud-reviewer/lib/deepseek.mjs');
  for (const line of tokenLines(root, estimateTokens)) console.log(line);
}
