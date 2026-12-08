// @ts-check
// A manual tail's settings read against the registry (#924): each RT_ name a step names is one a tool reads, set in a
// file of its own level, and never a project-level key by hand: a setting a deployment needs ships as an update
// migration (instructions/release.md, #923).
import { ENV_FILE, HOMES, LOCAL_FILES, MACHINE_DIR, nearest, NOT_SETTINGS, PRODUCT_FILE, REGISTRY } from '../lib/settings.mjs';

/** @typedef {import('../lib/settings.mjs').Entry} Entry */
/** @typedef {{ level: 'ok' | 'error' | 'warn', text: string }} Item */
/** @typedef {{ name: string, level: 'local' | 'project' | 'system', machine: boolean, at: number }} File */
/** @typedef {{ kind: 'env' | 'file' | 'mention' | 'set' | 'prose', file: File | null, value: string | null }} Use */

const NAME = /(?<![A-Za-z0-9_])RT_[A-Z0-9_]*[A-Z0-9](?![A-Za-z0-9_])/g;
const MIGRATION = 'ship it as an update migration (instructions/release.md): a setting a deployment needs is never a manual tail';
const FILES = [
  { re: new RegExp(String.raw`(?:~\/)?(?:\.config\/${MACHINE_DIR}\/)?(?:${LOCAL_FILES.map((f) => f.replace('.', String.raw`\.`)).join('|')})(?![\w.-])|~\/\.config\/${MACHINE_DIR}\/`, 'g'), level: 'local', machine: true },
  { re: new RegExp(`${PRODUCT_FILE.replace(/\./g, String.raw`\.`)}(?![\\w.-])`, 'g'), level: 'project', machine: false },
  { re: new RegExp(`${ENV_FILE.replace(/\./g, String.raw`\.`)}(?![\\w.-])`, 'g'), level: 'local', machine: false },
  { re: /settings\.defaults\.conf(?![\w.-])/g, level: 'system', machine: false },
];
// The words that follow `NAME=value` in a sentence; any other word is the command the assignment is the environment of.
const PROSE = new Set(['in', 'into', 'to', 'on', 'under', 'at', 'of', 'for', 'and', 'or', 'then', 'from', 'inside', 'as', 'is', 'if', 'when', 'with', 'by', 'the', 'there', 'here', 'below', 'above']);
// A bare name beside a file is put there only by one of these words before it (#972); else it is removed or only named.
const PUT = /\b(?:add|put|set|write|append|echo|export)\b/i;

/** @type {Map<string, Entry>} */
const byName = new Map(REGISTRY.map((e) => [e.variable, e]));
for (const e of REGISTRY) if (e.was) byName.set(String(e.was), e);
const notSetting = new Map(NOT_SETTINGS.flatMap((n) => n.names.map((name) => [name, n])));

/** @param {string} line @returns {File[]} */
function filesIn(line) {
  /** @type {File[]} */
  const out = [];
  for (const f of FILES) for (const m of line.matchAll(f.re)) if (!out.some((o) => m.index >= o.at && m.index < o.at + o.name.length)) out.push({ name: m[0], level: /** @type {File['level']} */ (f.level), machine: f.machine, at: m.index });
  return out.sort((a, b) => a.at - b.at);
}

/** @param {string} after the text right after the name */
function valueOf(after) {
  if (!after.startsWith('=')) return { value: null, rest: after };
  const raw = /** @type {RegExpMatchArray} */ (after.slice(1).match(/^(?:'[^']*'|"[^"]*"|[^\s`'"),;]*)/))[0];
  return { value: raw.replace(/^(['"])(.*)\1$/, '$2'), rest: after.slice(1 + raw.length) };
}

/** @param {string} rest */
const commandFollows = (rest) => {
  const word = rest.match(/^\s+(?:[A-Z_][A-Z0-9_]*=\S*\s+)*([A-Za-z.~/$][\w./-]*)/)?.[1];
  return word != null && !PROSE.has(word.toLowerCase());
};

/** A file on the name's line, the first after it before one before it; else the one file the whole step names. @param {string} line @param {number} at @param {string} name @param {File[]} stepFiles @returns {Use} */
function useOf(line, at, name, stepFiles) {
  const { value, rest } = valueOf(line.slice(at + name.length));
  if (value != null && commandFollows(rest)) return { kind: 'env', file: null, value };
  const here = filesIn(line);
  const file = here.find((f) => f.at > at) ?? here.at(-1) ?? (new Set(stepFiles.map((f) => f.name)).size === 1 ? stepFiles[0] : null);
  if (file) return { kind: value != null || PUT.test(line.slice(0, at)) ? 'file' : 'mention', file, value };
  return { kind: value == null ? 'prose' : 'set', file: null, value };
}

/** @param {Entry} entry */
const homesOf = (entry) => entry.levels.map((l) => HOMES[l]).join('; ');

/** @param {string} name @param {Entry} entry @param {File} file @param {string | null} value @returns {Item} */
function fileVerdict(name, entry, file, value) {
  if (!entry.levels.includes(file.level)) {
    const project = entry.levels.includes('project') ? `, and ${MIGRATION}` : '';
    return { level: 'error', text: `${name} goes into ${file.name}, a ${file.level}-level file, and it is a setting of the ${entry.levels.join(' or ')} level: its file is ${homesOf(entry)}, which the loader reads${project}` };
  }
  if (entry.checkoutOnly && file.machine && value !== '') return { level: 'error', text: `${name} goes into ${file.name}, which every deployment on this machine reads: only the deployment checkout's ${ENV_FILE} (or the environment) may set it` };
  if (file.level === 'project') return { level: 'error', text: `${name} is set by hand in ${file.name}: ${MIGRATION}` };
  return { level: 'ok', text: `${name} goes into ${file.name}, a file of its level (${file.level})` };
}

/** A bare name beside a file it is not put into: a warning only where putting it there would be refused. @param {string} name @param {Entry} entry @param {File} file @returns {Item | null} */
function mentionVerdict(name, entry, file) {
  if (fileVerdict(name, entry, file, null).level !== 'error') return null;
  return { level: 'warn', text: `${name} is named beside ${file.name} with no NAME=value and no add, put or set: if the step puts it there, its file is ${homesOf(entry)}` };
}

/** Null where nothing is to be said (a known name in a command's environment, or a non-setting in prose). @param {string} name @param {Use} use @returns {Item | null} */
function verdict(name, use) {
  const entry = byName.get(name);
  const not = notSetting.get(name);
  // #972: a warning, since a car of the same train may add the name before it merges.
  if (!entry && !not) return { level: 'warn', text: `${name}: no tool reads it yet (neither REGISTRY nor NOT_SETTINGS in lib/settings.mjs has it): a misspelt name (the nearest known one is ${nearest(name, REGISTRY)?.variable}), or one a car of this train adds?` };
  if (use.kind === 'env') return null;
  if (not) return use.kind === 'file' ? { level: 'error', text: `${name} is not a setting (${not.why}): no file may set it, ${use.file?.name} included; give it to a command's environment` } : null;
  if (!entry) return null;
  if (use.kind === 'mention') return mentionVerdict(name, entry, /** @type {File} */ (use.file));
  if (use.file) return fileVerdict(name, entry, use.file, use.value);
  if (use.kind === 'set' && entry.levels.includes('project')) return { level: 'error', text: `${name} is a project-level key, set by a step: ${MIGRATION}` };
  return { level: 'warn', text: `${name} is named with no file to put it in: say which (${homesOf(entry)})${entry.levels.includes('project') ? `; a project-level key: ${MIGRATION}` : ''}` };
}

/** Every line, comments cut, fenced commands kept. @param {unknown} text @returns {Item[]} */
export function tailCheck(text) {
  const lines = String(text ?? '').replace(/<!--[\s\S]*?-->/g, '').replace(/\\\r?\n/g, ' ').split('\n');
  const stepFiles = lines.flatMap(filesIn);
  /** @type {Item[]} */
  const out = [];
  for (const line of lines) {
    for (const m of line.matchAll(NAME)) {
      const v = verdict(m[0], useOf(line, m.index, m[0], stepFiles));
      if (v && !out.some((o) => o.text === v.text)) out.push(v);
    }
  }
  return out;
}

/** The make-up's section, empty for a tail that names no setting; `unread` a journal that could not be read. @param {{ manual?: string | null, steps?: { stepId: string, title: string | null, status: string }[] | null, unread?: string | null }} o @returns {Item[]} */
export function tailItems({ manual = null, steps = [], unread = null }) {
  /** @type {Item[]} */
  const out = [];
  const said = (/** @type {string} */ where, /** @type {Item[]} */ items) => out.push(...items.map((i) => ({ level: i.level, text: `${where}: ${i.text}` })));
  if (manual) said('the **Manual:** line', tailCheck(manual));
  for (const s of (steps ?? []).filter((x) => x.status === 'open')) said(`\`${s.stepId}\``, tailCheck(s.title));
  if (unread) out.push({ level: 'warn', text: `the journal's manual steps could not be read (${unread}): only the **Manual:** line is checked against the registry` });
  return out;
}

export const TAIL_MARK = '<!-- tail-check -->';
const ICON = { error: '❌', warn: '⚠️' };

/** The lines a close-out's step renders under it; ✅ says nothing there. @param {unknown} text @param {string} indent */
export const tailLines = (text, indent) =>
  tailCheck(text)
    .filter((i) => i.level !== 'ok')
    .map((i) => `${indent}${ICON[/** @type {'error' | 'warn'} */ (i.level)]} ${i.text} (#924) ${TAIL_MARK}`);
