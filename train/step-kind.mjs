// @ts-check
// A manual step's kind, read from its words (#959): only ALLOWED kinds may stay a person's step; any other ships as an
// update's machine step. NULL is a row written before the column: unknown, never guessed.
import { TAIL_MARK } from './manual-tail.mjs';

/** @typedef {{ stepId: string, status: string, kind?: string | null, title?: string | null, blocks?: string | null }} Kinded */

export const ALLOWED_KINDS = Object.freeze(['migration', 'journal', 'access', 'money', 'decision', 'device']);
const OTHER_KINDS = Object.freeze(['cloud_deploy', 'journal_update', 'setting', 'other']);
export const KINDS = Object.freeze([...ALLOWED_KINDS, ...OTHER_KINDS]);

const BLOCKS = /\*\*Blocks:\*\*\s*next train/i;
const JOURNAL = /\b(?:journal|BigQuery|bq|setup\.sh|manual_steps|dataset)\b/i;
const DESTRUCTIVE = /\b(?:drop|delete|truncate|rewrite|backfill|destructive|remove)\b/i;
// #1050, #1026: a deploy's own identity (`--service-account x@p.iam.gserviceaccount.com`, `--set-secrets K=k:1`) grants nothing.
const IDENTITY = /--(?:(?:impersonate-)?service-account|(?:set|update|remove)-secrets)(?:[= ]\S+)?|--clear-secrets\b|\S+@\S+\.iam\.gserviceaccount\.com/gi;
const SETTING = /\bRT_[A-Z0-9_]+|\b[Ss]ettings? migrations?\b/;
// #1457: a line applying the system's own settings or journal migration is the update's machine step, never a migration.
const APPLIES = { test: (/** @type {string} */ words) => words.split('\n').some((l) => /\bappl(?:y|ies|ying)\b.*?\bmigrations?\b/i.test(l) && !SETTING.test(l) && !JOURNAL.test(l)) };
// First match wins: a step that grants a role to deploy is an access step, and the owner's call on a deploy a decision.
const RULES = /** @type {const} */ ([
  ['migration', /\bsupabase\b[\s\S]*\bmigrat|\bmigrat[\s\S]*\bsupabase\b|supabase\s+(?:db\s+push|migration)|\b\d{14}_\w+/i],
  ['migration', APPLIES],
  ['money', /\b(?:billing|budget|invoice|payment|pricing|stripe|subscription|money)\b/i],
  ['access', /\b(?:IAM|roles?|service[- ]accounts?|access|permissions?|grant|collaborators?|keys?|secrets?|credentials?)\b/i],
  ['device', /\b(?:device|phone|iphone|ipad|android|tablet|testflight)\b/i],
  ['decision', /\b(?:decides?|decisions?|choose|owner's (?:call|choice|word)|approve)\b/i],
  ['cloud_deploy', /\b(?:deploy|redeploy|cloud run|wrangler|edge functions?|gcloud (?:run|functions)|firebase)\b/i],
  ['setting', SETTING],
]);

/** @param {unknown} text @param {{ blocks?: string | null }} [o] @returns {string} */
export function kindOf(text, { blocks = null } = {}) {
  const words = String(text ?? '').replace(/<!--[\s\S]*?-->/g, '');
  const rule = RULES.find(([kind, re]) => re.test(kind === 'access' ? words.replace(IDENTITY, '') : words));
  if (rule && ALLOWED_KINDS.includes(rule[0])) return rule[0];
  if (JOURNAL.test(words) && DESTRUCTIVE.test(words)) return blocks === 'next train' || BLOCKS.test(words) ? 'journal' : 'journal_update';
  if (rule) return rule[0];
  return JOURNAL.test(words) ? 'journal_update' : 'other';
}

/** #1135: only an open step is held for its kind, a done one never; NULL is unknown, never held. @param {Kinded} s */
export const outsideKinds = (s) => s.status === 'open' && s.kind != null && !ALLOWED_KINDS.includes(s.kind);

/** @param {Kinded} s */
export const kindNote = (s) => `${s.stepId} "${s.title ?? s.stepId}" is of kind ${s.kind}, outside the allowed kinds (${ALLOWED_KINDS.join(', ')}): ship it as an update's machine step, or --drop it with --why`;

/** The line step 7 renders under such a step, stripped and drawn again with the settings check's. @param {Kinded} s @param {string} indent */
export const kindLines = (s, indent) => (outsideKinds(s) ? [`${indent}❌ of kind ${s.kind}, outside the allowed kinds (${ALLOWED_KINDS.join(', ')}): ship it as an update's machine step, or drop it (#959) ${TAIL_MARK}`] : []);
