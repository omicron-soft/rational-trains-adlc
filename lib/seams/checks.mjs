#!/usr/bin/env node
// @ts-check
//   node rational-trains/lib/seams/checks.mjs --app <dir> [--root <dir>] [--out <file>]
// The app's lint, format and type checks (RT_LINT, RT_FORMAT_CHECK, RT_TYPECHECK, RT_FORMAT_FIX) as run-tests.sh runs
// them, NUL-terminated: each check's report name, then a package script's name, cmd:<command> or absent:<why>. --out
// writes each check's declaration, which report.mjs reads. Exit 1 with every problem when a declaration breaks its table.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../../cloud-reviewer/lib/main.mjs';
import { ConfigError, NONE } from '../settings.mjs';
import { CMD, product, productFact, productFacts, REPO_ROOT } from '../product.mjs';
import { tableProblems } from './validate.mjs';

/** @typedef {{ check: string, name: string, declared: boolean, run: string, fix?: string, files?: string, count?: string }} Check */
const ABSENT = 'absent:';

/** Unset is the old path: the script, in the app's manifest or, for the format check, the root's. */
const CHECKS = Object.freeze([
  { check: 'lint', name: 'lint', key: 'lint', variable: 'RT_LINT', script: 'lint', root: false },
  { check: 'format', name: 'format', key: 'formatCheck', variable: 'RT_FORMAT_CHECK', script: 'format:check', root: true },
  { check: 'types', name: 'typecheck', key: 'typecheck', variable: 'RT_TYPECHECK', script: 'typecheck', root: false },
]);

/** A manifest that cannot be read is run, and fails, rather than read as absent (#1694). @param {string} file @param {string} script */
function hasScript(file, script) {
  try {
    return Boolean(JSON.parse(fs.readFileSync(file, 'utf8')).scripts?.[script]);
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT';
  }
}

/** A declaration file held to checks.schema.json's, its check the one it is named for. @param {string} file @param {string} check @param {string} variable */
function declarationOf(file, check, variable) {
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new ConfigError(`${variable} names ${file}, which cannot be read: ${/** @type {Error} */ (error).message}`);
  }
  const problems = tableProblems(doc, 'checks.schema.json', 'declaration');
  if (!problems.length && doc.check !== check) problems.push(`$.check: ${JSON.stringify(doc.check)}, where ${variable} declares ${check}`);
  if (!problems.length && doc.count) {
    try {
      new RegExp(doc.count); // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- only compiled, to refuse a declaration whose pattern is not one
    } catch (error) {
      problems.push(`$.count: not a pattern: ${/** @type {Error} */ (error).message}`);
    }
  }
  if (problems.length) throw new ConfigError(`${file} (${variable}) breaks the checks seam's table:\n${problems.join('\n')}`);
  return doc;
}

/** The remedy a failed format check prints, the command as written (#460). @param {string | null} value */
const fixOf = (value) => (value == null ? undefined : value === NONE ? 'no fix declared (RT_FORMAT_FIX=none)' : value.startsWith(CMD) ? `run \`${value.slice(CMD.length)}\` and commit the result` : `run the package script \`${value}\` and commit the result`);

/** @param {{ app: string, root?: string, fact?: (key: string) => string | null, only?: string }} where @returns {Check[]} */
export function checksOf({ app, root = process.cwd(), fact = productFact, only }) {
  return CHECKS.filter((c) => only == null || c.check === only).map(({ check, name, key, variable, script, root: atRoot }) => {
    const value = fact(key);
    const declared = value != null;
    /** @type {Check} */
    let out;
    if (value === NONE) out = { check, name, declared, run: `absent:${variable}=none` };
    else if (value?.endsWith('.json') && !value.startsWith(CMD)) {
      const { command, ...rest } = declarationOf(path.resolve(root, value), check, variable);
      out = { ...rest, name, declared, run: `${CMD}${command}`, ...(rest.fix ? { fix: `run \`${rest.fix}\` and commit the result` } : {}) };
    } else if (value?.startsWith(CMD)) out = { check, name, declared, run: value };
    else {
      const wanted = value ?? script;
      const manifest = path.join(atRoot ? '.' : app, 'package.json');
      out = { check, name, declared, run: hasScript(path.resolve(root, manifest), wanted) ? wanted : `absent:no ${wanted} script in ${manifest}` };
    }
    const fix = check === 'format' ? (fixOf(fact('formatFix')) ?? out.fix ?? (declared ? 'no fix declared (RT_FORMAT_FIX)' : undefined)) : undefined;
    return { ...out, ...(fix ? { fix } : {}) };
  });
}

/** checksOff's facts from a deployment's: the seam's own, and RT_STATIC_BASELINES as none or not. @param {ReturnType<typeof productFacts>} facts */
export const offFacts = (facts) => (/** @type {string} */ key) => (key === 'staticBaselines' ? (facts.calibrationNone(key) ? NONE : null) : facts.get(key));

/** @param {() => string | null} said @param {string} unread */
function saidOr(said, unread) {
  try {
    return said();
  } catch {
    return unread;
  }
}

/**
 * #2104: the checks the trains neither pass nor fail, each with why; it never throws, an unread one is a line of its own.
 * @param {{ app?: string, root?: string, fact?: (key: string) => string | null }} [where] @returns {string[]}
 */
export function checksOff({ app, root = REPO_ROOT, fact } = {}) {
  const factOf = (/** @type {string} */ key) => (fact ?? offFacts(productFacts()))(key);
  const off = CHECKS.map(({ check, name }) =>
    saidOr(() => {
      const [{ run }] = checksOf({ app: app ?? product().appDir, root, fact: factOf, only: check });
      return run.startsWith(ABSENT) ? `${name} (${run.slice(ABSENT.length)})` : null;
    }, `${name}: its declaration cannot be read`),
  );
  off.push(saidOr(() => (factOf('staticBaselines') === NONE ? 'static baselines (RT_STATIC_BASELINES=none)' : null), 'static baselines: RT_STATIC_BASELINES cannot be read'));
  return /** @type {string[]} */ (off.filter(Boolean));
}

/** The signal's line, or null when every check runs. @param {Parameters<typeof checksOff>[0]} [where] */
export function checksOffLine(where) {
  const off = checksOff(where);
  return off.length ? `checks off: ${off.join(', ')}` : null;
}

if (isMain(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { app: { type: 'string' }, root: { type: 'string' }, out: { type: 'string' } } });
    if (!values.app) throw new Error('usage: checks.mjs --app <dir> [--root <dir>] [--out <file>]');
    const checks = checksOf({ app: values.app, root: values.root });
    if (values.out) fs.writeFileSync(values.out, `${JSON.stringify(checks, null, 2)}\n`);
    process.stdout.write(checks.map((c) => `${c.name}\0${c.run}\0`).join(''));
  } catch (error) {
    process.stderr.write(`checks: ${/** @type {Error} */ (error).message}\n`);
    process.exitCode = 1;
  }
}
