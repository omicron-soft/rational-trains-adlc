// @ts-check
// The system's prompt texts, read from this tool's own rational-trains/prompts/ (never a checkout under review; the
// Gemini image carries the folder), and a product's facts page parsed into the reviewers' prompt.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROMPTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'prompts');

const PART = /^[a-z][a-z0-9-]*$/;
/** @param {string} name */
const isName = (name) => typeof name === 'string' && name.split('/').every((part) => PART.test(part));
const SLOT = /\{\{([A-Za-z][A-Za-z0-9]*)\}\}/g;

/** @type {Map<string, string>} */
const cache = new Map();

/**
 * A prompt's text, its final newline taken off; throws when the file is missing.
 * @param {string} name
 * @param {string} [dir]  tests pass their own
 */
export function promptText(name, dir = PROMPTS_DIR) {
  if (!isName(name)) throw new Error(`a prompt's name is its path under prompts/ without .txt, not ${JSON.stringify(String(name).slice(0, 60))}`);
  const file = path.join(dir, `${name}.txt`);
  const hit = cache.get(file);
  if (hit != null) return hit;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`the prompt ${name} is not in ${dir} (${/** @type {NodeJS.ErrnoException} */ (error).code ?? error}): this tool's own copy of rational-trains/prompts/ is incomplete`);
  }
  if (text.includes('\r')) throw new Error(`${file} has a carriage return: prompts are written with \\n line endings`);
  text = text.endsWith('\n') ? text.slice(0, -1) : text;
  cache.set(file, text);
  return text;
}

/**
 * Each {{slot}} filled in one pass (a value is never read for slots); a slot with no value or a value with no slot throws.
 * @param {string} template
 * @param {Record<string, string>} values
 * @param {string} [name]  for the error
 */
export function fillPrompt(template, values, name = 'a prompt') {
  for (const [key, value] of Object.entries(values)) {
    if (typeof value !== 'string') throw new Error(`${name}: {{${key}}} is given ${typeof value}, not text`);
  }
  const used = new Set();
  // A slot alone on its line with an empty value takes its line with it.
  const lines = template.replace(/^\{\{([A-Za-z][A-Za-z0-9]*)\}\}\n/gm, (whole, key) => {
    if (!Object.hasOwn(values, key) || values[key] !== '') return whole;
    used.add(key);
    return '';
  });
  const text = lines.replace(SLOT, (whole, key) => {
    if (!Object.hasOwn(values, key)) throw new Error(`${name}: {{${key}}} has no value`);
    used.add(key);
    return values[key];
  });
  const unused = Object.keys(values).filter((key) => !used.has(key));
  if (unused.length) throw new Error(`${name}: no {{${unused[0]}}} in it, so the value given for it would be lost`);
  return text;
}

/** @param {string} name @param {Record<string, string>} [values] */
export const prompt = (name, values = {}) => fillPrompt(promptText(name), values, name);

export const FACTS = Object.freeze({ Product: 'product', 'Blind spots': 'blindSpots', Calibration: 'calibration', 'Example finding': 'example' });

/** @typedef {{ product?: string, blindSpots?: string, calibration?: string, example?: string }} Facts */

/**
 * Each FACTS `## <section>`'s one fenced `text` block, byte for byte; a block no prompt has a place for throws.
 * @param {string} text
 * @param {string} [where]  for the error
 * @returns {Facts}
 */
export function parseFacts(text, where = 'the facts page') {
  const source = String(text);
  if (source.includes('\r')) throw new Error(`${where} has a carriage return: its facts would reach every reviewer with it`);
  const lines = source.split('\n');
  /** @type {Record<string, string>} */
  const facts = {};
  let section = null;
  for (let i = 0; i < lines.length; i++) {
    const heading = /^## (.+?)\s*$/.exec(lines[i]);
    if (heading) {
      section = heading[1];
      continue;
    }
    const open = /^(`{3,}|~{3,})\s*(\S*)\s*$/.exec(lines[i]);
    if (!open) continue;
    const end = lines.findIndex((line, j) => j > i && line.trimEnd() === open[1]);
    if (end < 0) throw new Error(`${where}, line ${i + 1}: a code block that never closes`);
    if (open[2] === 'text') {
      const key = section != null && Object.hasOwn(FACTS, section) ? FACTS[/** @type {keyof typeof FACTS} */ (section)] : null;
      if (!key) throw new Error(`${where}, line ${i + 1}: a text block under ${section == null ? 'no ## heading' : `"## ${section}"`}, which is no fact this system's prompt has a place for (${Object.keys(FACTS).join(', ')})`);
      if (Object.hasOwn(facts, key)) throw new Error(`${where}, line ${i + 1}: a second text block under "## ${section}": one fact, one block`);
      const body = lines.slice(i + 1, end).join('\n');
      if (!body.trim()) throw new Error(`${where}, line ${i + 1}: the "## ${section}" block is empty`);
      // A prompt's slots are filled after the fact goes in, so a fact may not hold one.
      if (/\{\{/.test(body)) throw new Error(`${where}, line ${i + 1}: the "## ${section}" block holds "{{", which a prompt reads as a slot`);
      facts[key] = body;
    }
    i = end;
  }
  return facts;
}
