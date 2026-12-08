// @ts-check
// The comment rule: which line of a file is a comment, a blank or code.
import { pathsIn } from './product-paths.mjs';

/** [path, comment start], first path match wins; the product's own (.rational/paths.json) before these. @type {ReadonlyArray<readonly [RegExp, RegExp]>} */
export const COMMENT_RULES = Object.freeze([
  [/\.(js|mjs|cjs|jsx|ts|tsx|mts|css|scss|kt|kts|java|scala|groovy|gradle|swift|dart|go|rs|cs|c|h|cc|cpp|hpp)$/, /^(\/\/|\/\*|\*)/],
  [/\.sql$/, /^(--|\/\*|\*)/],
  [/\.(sh|bash|ya?ml|py|toml|env)$|(^|\/)(\.env(\.[^/]*)?|Dockerfile|\.gitignore)$/, /^#(?!!)/],
]);

export const TYPE_TAG = /@(type|param|returns|typedef|property)\s*\{|@template\b/;

/** @type {ReadonlyArray<readonly [RegExp, RegExp]> | undefined} */
let productRules;
const productComments = () => (productRules ??= pathsIn().comments);

/**
 * The comment pattern of a file's path, or undefined.
 * @param {unknown} file @param {ReadonlyArray<readonly [RegExp, RegExp]>} [own] the product's, its working tree's by default
 * @returns {RegExp | undefined}
 */
export const commentRule = (file, own = productComments()) => [...own, ...COMMENT_RULES].find(([re]) => re.test(String(file ?? '')))?.[1];

const HASH_FILES = /\.(?:conf|service|timer|example)$/;

/** commentRule, else `#` for a script its `#!` names or a conf or unit file. @param {unknown} file @param {string} text @returns {RegExp | undefined} */
export const commentRuleOf = (file, text) => commentRule(file) ?? (text.startsWith('#!') || HASH_FILES.test(String(file ?? '')) ? COMMENT_RULES[2][1] : undefined);

/** @param {RegExp | undefined} rule @param {string} line @returns {'blank' | 'comment' | 'type_comment' | 'code'} */
export function lineKind(rule, line) {
  const text = line.trim();
  if (!text) return 'blank';
  if (!rule?.test(text)) return 'code';
  return TYPE_TAG.test(text) ? 'type_comment' : 'comment';
}

const REF = /(\w*)#\d+(?!\w)/g;
const CHAIN = /#\d+\s*(?:→|->|=>)\s*[\w./-]*#\d+/g;

/**
 * `bare`: references behind no code in `codes` (any lowercase word when it is empty); `chains`: two joined by an arrow.
 * @param {string} line
 * @param {{ has: (code: string) => boolean, size: number }} codes
 * @returns {{ bare: number, chains: number }}
 */
export function anchorCounts(line, codes) {
  let bare = 0;
  for (const [, word] of line.matchAll(REF)) if (!(codes.size ? codes.has(word) : /^[a-z][a-z0-9]*$/.test(word))) bare += 1;
  return { bare, chains: line.match(CHAIN)?.length ?? 0 };
}

/** @typedef {{ code: number, comment: number, blank: number, type_comment: number }} FileKinds */

/**
 * `comment` counts every comment line, `type_comment` those with a TYPE_TAG; a trailing newline opens no blank line.
 * @param {unknown} file
 * @param {string} text
 * @param {ReadonlyArray<readonly [RegExp, RegExp]>} [own] the product's rules, its working tree's by default
 * @returns {FileKinds}
 */
export function fileKinds(file, text, own) {
  const rule = commentRule(file, own);
  const out = { code: 0, comment: 0, blank: 0, type_comment: 0 };
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  for (const line of lines) {
    const kind = lineKind(rule, line);
    if (kind === 'type_comment') out.comment += 1;
    out[kind] += 1;
  }
  return out;
}
