#!/usr/bin/env node
// @ts-check
// node rational-trains/ci/adapters/supabase-migrations/check.mjs <migrations folder>: SARIF 2.1.0 on stdout, one run, over
// the migrations the branch added or changed (#1504; docs/designs/product-seams.md, "A reference adapter: Supabase
// migrations"). It reads files and git only: no database, no network, no package.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** The static context a cloud run uploads (`<system prefix>ci/static-context.json`), beside this copy of the system. */
const CONTEXT = path.resolve(HERE, '../../static-context.json');
const USAGE = 'usage: node rational-trains/ci/adapters/supabase-migrations/check.mjs <migrations folder>';

const RULES = Object.freeze({
  immutable: 'a migration the merge base has, changed or removed: a merged migration is history, and new behaviour is a new migration',
  drop: 'drops a table, schema, type, column or constraint an older release may still read',
  rename: 'renames what an older release names',
  narrow: 'narrows what an older release may write',
  data: 'rewrites or removes rows an older release may still read',
  mark: 'a -- contract: mark with no reason, or not directly above a statement: it exempts nothing',
});

/**
 * @typedef {{ code: string, line: number, reason?: string }} Statement
 * @typedef {{ text: string, line: number }} Body
 * @typedef {{ line: number, reason: string, alone: boolean, inside: boolean }} Mark
 * @typedef {{ statements: Statement[], marks: Mark[], bodies: Body[], problems: { line: number, why: string }[] }} Lexed
 * @typedef {{ rule: string, table?: string, constraint?: string, op?: string, what?: string, line?: number, reason?: string }} Act
 * @typedef {{ rule: string, file: string, line: number, message: string, reason?: string }} Finding
 * @typedef {(args: string[]) => string} Git
 */

const END = String.raw`(?![\w"$])`;
const at = (/** @type {string} */ word) => String.raw`(?<![\w"$])${word}${END}`;
const IDENT = String.raw`(?:"[^"]*"|[a-z_\u0080-￿][a-z0-9_$\u0080-￿]*)`;
const NAME = String.raw`${IDENT}(?: ?\. ?${IDENT})*`;
const NAMES = String.raw`(?:only )?${NAME}(?: ?, ?(?:only )?${NAME})*`;
const TAG = /\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/y;

const norm = (/** @type {string} */ name) => name.replace(/[\s"]/g, '').replace(/^public\./, '');
const namesIn = (/** @type {string} */ list) => list.split(',').map((n) => norm(n.trim().replace(/^only /, '')));

/** @typedef {Lexed & { text: string, i: number, line: number, code: string, start: number }} Lexer */

/** @param {Lexer} s @param {number} end @param {string} [emit] */
function advance(s, end, emit = ' ') {
  s.line += s.text.slice(s.i, end).split('\n').length - 1;
  s.code += emit;
  s.i = end;
}

/** @param {Lexer} s @param {number} end @param {string} emit a token of the statement under way, which starts it where none has */
function token(s, end, emit) {
  if (!s.start) s.start = s.line;
  advance(s, end, emit);
}

/** @param {Lexer} s @param {string} why the construct the file leaves open: the rest of it is not read */
function unclosed(s, why) {
  s.problems.push({ line: s.line, why: `${why} that never closes, so the rest of the file is not read` });
  advance(s, s.text.length);
}

/** @param {Lexer} s */
function flush(s) {
  const code = s.code.replace(/\s+/g, ' ').trim().toLowerCase();
  if (code) s.statements.push({ code, line: s.start });
  s.code = '';
  s.start = 0;
}

/** @param {Lexer} s */
function lineComment(s) {
  const eol = s.text.indexOf('\n', s.i);
  const stop = eol === -1 ? s.text.length : eol;
  const mark = /^\s*contract:([^\r\n]*)\r?$/i.exec(s.text.slice(s.i + 2, stop));
  const before = s.text.slice(s.text.lastIndexOf('\n', s.i - 1) + 1, s.i);
  if (mark) s.marks.push({ line: s.line, reason: mark[1].trim(), alone: !before.trim(), inside: s.start > 0 });
  advance(s, stop);
}

/** @param {Lexer} s Postgres nests block comments. */
function blockComment(s) {
  let [j, depth] = [s.i + 2, 1];
  while (j < s.text.length && depth > 0) {
    const two = s.text.slice(j, j + 2);
    depth += two === '/*' ? 1 : two === '*/' ? -1 : 0;
    j += two === '/*' || two === '*/' ? 2 : 1;
  }
  if (depth > 0) unclosed(s, 'a block comment');
  else advance(s, j);
}

/** @param {Lexer} s @param {string} quote ' or " @param {boolean} backslash an E'' string's escapes @returns {number} the closing quote's index, -1 for none */
function closing(s, quote, backslash) {
  let j = s.i + 1;
  while (j < s.text.length) {
    if (backslash && s.text[j] === '\\') j += 2;
    else if (s.text[j] !== quote) j += 1;
    else if (s.text[j + 1] === quote) j += 2;
    else return j;
  }
  return -1;
}

/** @param {Lexer} s A string is no statement's text: it reads as ''. */
function string(s) {
  const end = closing(s, "'", /[eE]/.test(s.text[s.i - 1] ?? '') && !/[\w$]/.test(s.text[s.i - 2] ?? ''));
  if (end < 0) unclosed(s, 'a quoted string');
  else token(s, end + 1, "''");
}

/** @param {Lexer} s A quoted name, lower-cased, its other characters _, so no keyword is read inside it. */
function quotedName(s) {
  const end = closing(s, '"', false);
  if (end < 0) return unclosed(s, 'a quoted name');
  return token(s, end + 1, `"${s.text.slice(s.i + 1, end).replace(/""/g, '"').toLowerCase().replace(/[^a-z0-9_$]/g, '_')}"`);
}

/** @param {Lexer} s @returns {boolean} whether a dollar-quoted body starts here: it reads as $body<n>$, its text kept apart */
function dollarBody(s) {
  if (/[\w$]/.test(s.text[s.i - 1] ?? '')) return false;
  TAG.lastIndex = s.i;
  const tag = TAG.exec(s.text)?.[0];
  if (!tag) return false;
  const close = s.text.indexOf(tag, s.i + tag.length);
  if (close < 0) unclosed(s, `a dollar-quoted body (${tag})`);
  else {
    s.bodies.push({ text: s.text.slice(s.i + tag.length, close), line: s.line });
    token(s, close + tag.length, ` $body${s.bodies.length - 1}$ `);
  }
  return true;
}

/** @param {Lexer} s */
function step(s) {
  const [c, two] = [s.text[s.i], s.text.slice(s.i, s.i + 2)];
  if (two === '--') return lineComment(s);
  if (two === '/*') return blockComment(s);
  if (c === "'") return string(s);
  if (c === '"') return quotedName(s);
  if (c === '$' && dollarBody(s)) return undefined;
  if (c === ';') flush(s);
  return c === ';' || /\s/.test(c) ? advance(s, s.i + 1, c === ';' ? '' : ' ') : token(s, s.i + 1, c);
}

/**
 * The statements of SQL text, each with the line it starts on: comments, strings and dollar-quoted bodies are no
 * statement's text, and `;` ends one. @param {string} text @returns {Lexed}
 */
function lex(text) {
  /** @type {Lexer} */
  const s = { text, i: 0, line: 1, code: '', start: 0, statements: [], marks: [], bodies: [], problems: [] };
  while (s.i < text.length) step(s);
  flush(s);
  const { statements, marks, bodies, problems } = s;
  return { statements, marks, bodies, problems };
}

/** Each mark to the statement directly below it (comment lines between them allowed), or a `mark` finding. @param {string} text @param {Lexed} lexed @returns {Act[]} */
function attach(text, { statements, marks }) {
  const rows = text.split('\n');
  return marks.flatMap((m) => {
    let next = m.line + 1;
    while (/^\s*--/.test(rows[next - 1] ?? '')) next += 1;
    const below = statements.find((st) => st.line === next);
    const why = !m.reason ? 'gives no reason after the colon' : !m.alone || m.inside ? 'is not on a line of its own' : !below ? 'has no statement directly below it' : null;
    if (why) return [{ rule: 'mark', line: m.line, what: `this -- contract: mark ${why}` }];
    if (below) below.reason = below.reason ? `${below.reason}; ${m.reason}` : m.reason;
    return [];
  });
}

/** A permanent table only: a temporary one can share an existing table's name, and exempts nothing (PR #1627's C2). */
const CREATE_TABLE = new RegExp(String.raw`^create (?:unlogged )?table (?!if not exists )(${NAME})`);
const ROUTINE = new RegExp(String.raw`^create (?:or replace )?(?:function|procedure) (${NAME}) ?\(`);
const ALTER_TABLE = new RegExp(String.raw`^alter table (?:if exists )?(?:only )?(${NAME})(?: ?\*)? (.*)$`);
/** @type {[RegExp, string][]} a statement on tables, which raises its rule unless every one was created earlier in the file */
const ON_TABLES = [
  [new RegExp(String.raw`^drop table (?:if exists )?(${NAMES})`), 'drop'],
  [new RegExp(String.raw`^update (?:only )?(${NAME})(?: ?\*)?(?: (?:as )?${IDENT})? set${END}`), 'data'],
  [new RegExp(String.raw`^delete from (?:only )?(${NAME})`), 'data'],
  [new RegExp(String.raw`^truncate (?:table )?(?!on${END})(${NAMES})`), 'data'],
  [new RegExp(String.raw`^merge into (?:only )?(${NAME})`), 'data'],
  [new RegExp(String.raw`^insert into (${NAME})(?=.* on conflict${END}.*do update set${END})`), 'data'],
  [new RegExp(String.raw`^create unique index (?:concurrently )?(?:if not exists )?(?:${IDENT} )?on (?:only )?(${NAME})`), 'narrow'],
];
/** @type {[RegExp, string][]} */
const ELSEWHERE = [
  [new RegExp(`^drop (?:schema|type)${END}`), 'drop'],
  [new RegExp(String.raw`^alter (?!table )[^;]*${at('rename')}`), 'rename'],
];
/** @type {[RegExp, string, boolean?][]} an ALTER TABLE action's rule; the third marks a named constraint, captured */
const ACTIONS = [
  [/^(?:rename|set schema) /, 'rename'],
  [new RegExp(String.raw`^drop constraint (?:if exists )?(${IDENT})`), 'drop', true],
  [/^drop /, 'drop'],
  [new RegExp(String.raw`^alter (?:column )?${IDENT} (?:set data )?type${END}`), 'narrow'],
  [new RegExp(String.raw`^alter (?:column )?${IDENT} set not null${END}`), 'narrow'],
  [new RegExp(String.raw`^add constraint (${IDENT})`), 'narrow', true],
  [new RegExp(`^add (?:check|unique|primary key|foreign key|exclude)${END}`), 'narrow'],
  [new RegExp(`^add (?!.*${at('(?:default|generated)')}).*${at('(?:not null|primary key)')}`), 'narrow'],
];
const DYNAMIC = new RegExp(`${at('execute')}(?! (?:function|procedure)${END})`);
const COMMANDS = new RegExp(at('(?:alter|drop|update|delete|truncate|merge|insert|create)'), 'g');

/** @param {string} list an ALTER TABLE's actions @returns {string[]} split on the commas outside parentheses */
function actionsOf(list) {
  const parts = [];
  let [depth, from] = [0, 0];
  [...list].forEach((c, i) => {
    depth += c === '(' ? 1 : c === ')' ? -1 : 0;
    if (c === ',' && depth === 0) {
      parts.push(list.slice(from, i).trim());
      from = i + 1;
    }
  });
  return [...parts, list.slice(from).trim()];
}

/** @param {string} action @param {string} table @returns {Act[]} */
function actionAct(action, table) {
  const hit = ACTIONS.find(([re]) => re.test(action));
  if (!hit) return [];
  const [re, rule, named] = hit;
  return [{ rule, table, ...(named ? { constraint: norm(/** @type {RegExpExecArray} */ (re.exec(action))[1]), op: rule } : {}) }];
}

/** What one statement does, from its first word. @param {string} code @param {Set<string>} created @returns {Act[]} */
function classify(code, created) {
  const alter = ALTER_TABLE.exec(code);
  if (alter) return created.has(norm(alter[1])) ? [] : actionsOf(alter[2]).flatMap((a) => actionAct(a, norm(alter[1])));
  for (const [re, rule] of ON_TABLES) {
    const m = re.exec(code);
    if (m) return namesIn(m[1]).every((n) => created.has(n)) ? [] : [{ rule }];
  }
  const other = ELSEWHERE.find(([re]) => re.test(code));
  return other ? [{ rule: other[1] }] : [];
}

/**
 * Every command anywhere in `code`, in order, as one statement each (a DO block's, a WITH's): a table one creates exempts
 * the commands after it, unless `grants` is false. @param {string} code @param {Set<string>} created @param {boolean} [grants]
 * @returns {Act[]}
 */
function scan(code, created, grants = true) {
  return [...code.matchAll(COMMANDS)].flatMap((m) => {
    const table = CREATE_TABLE.exec(code.slice(m.index));
    if (table && grants) created.add(norm(table[1]));
    return table ? [] : classify(code.slice(m.index), created);
  });
}

/** A body that branches, loops or catches may create nothing, the table an old one (#1672). */
const BRANCHES = new RegExp(`${at('if')}.*${at('then')}|${at('(?:loop|exception|case)')}`);

const NESTED_DO = /(?<![\w"$])do (?:language [a-z_]+ )?\$body(\d+)\$/g;

/** @param {Lexed} lexed @returns {string[]} its statements in order, each with those of a DO block it runs; a routine's or a string's body stays inert */
const codesOf = (lexed) => lexed.statements.flatMap((st) => [st.code, ...[...st.code.matchAll(NESTED_DO)].flatMap((m) => codesOf(lex(lexed.bodies[Number(m[1])]?.text ?? '')))]);

/** @param {Act[]} acts @returns {Act[]} one of each */
const once = (acts) => [...new Map(acts.map((a) => [`${a.rule} ${a.table} ${a.constraint}`, a])).values()];

/**
 * An executed body (a DO block's, a routine's this file defines and calls), read command by command; what cannot be read
 * is said, never passed. A body reached only on some paths (its caller branches, a trigger fires it) grants nothing.
 * @param {Body | undefined} body @param {FileState} f @param {(why: string) => void} say @param {{ what: string, granted?: boolean }} reach
 */
function bodyActs(body, f, say, { what, granted = true }) {
  if (!body) {
    say(`${what} has no dollar-quoted body to read`);
    return [];
  }
  const inner = lex(body.text);
  if (inner.problems.length) say(`${what} holds ${inner.problems[0].why}`);
  const codes = codesOf(inner);
  if (codes.some((c) => DYNAMIC.test(c))) say(`${what} runs dynamic SQL (EXECUTE), which this check cannot read`);
  const grants = granted && !codes.some((c) => BRANCHES.test(c));
  return once(codes.flatMap((c) => [...scan(c, f.created, grants), ...calls(c, f, say, { runs: CALLED_IN_BODY, granted: grants })]));
}

/** @typedef {{ created: Set<string>, routines: Map<string, Body | undefined>, bodies: Body[], reading: Set<string> }} FileState */

/** @param {string} code @param {Body[]} bodies @returns {Body | undefined} the statement's first dollar-quoted body */
const bodyOf = (code, bodies) => bodies[Number(/\$body(\d+)\$/.exec(code)?.[1] ?? NaN)];

const TRIGGER = /^create (?:or replace )?(?:constraint )?trigger(?![\w"$])/;
const CALLED = /^(?:select|call|create (?:or replace )?(?:constraint )?trigger)(?![\w"$])/;
/** In a body a call may follow BEGIN, THEN or LOOP in the same statement. */
const CALLED_IN_BODY = new RegExp(at('(?:select|call|perform)'));
const escaped = (/** @type {string} */ name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * @param {string} code @param {FileState} f @param {(why: string) => void} say @param {{ runs?: RegExp, granted?: boolean }} [how]
 * @returns {Act[]} the bodies of routines this file defined, called here
 */
function calls(code, f, say, { runs = CALLED, granted = true } = {}) {
  if (!runs.test(code)) return [];
  const called = [...f.routines].filter(([name]) => !f.reading.has(name) && new RegExp(String.raw`(?<![\w"$])(?:public ?\. ?)?"?${escaped(name)}"? ?\(`).test(code)); // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- a name this file's own CREATE FUNCTION gave, escaped
  return called.flatMap(([name, body]) => {
    f.reading.add(name);
    try {
      return bodyActs(body, f, say, { what: `${name}(), called here,`, granted: granted && !TRIGGER.test(code) });
    } finally {
      f.reading.delete(name);
    }
  });
}

const [DO, EXECUTE, WITH] = [/^do(?![\w"$])/, /^execute(?![\w"$])/, /^with(?![\w"$])/];

/** @param {Statement} st @param {FileState} f @param {(why: string) => void} say @returns {Act[]} */
function statementActs({ code }, f, say) {
  if (DO.test(code)) return bodyActs(bodyOf(code, f.bodies), f, say, { what: 'a DO block' });
  if (EXECUTE.test(code)) say('EXECUTE runs a prepared statement, which this check cannot read');
  if (WITH.test(code)) return once(scan(code, f.created));
  const routine = ROUTINE.exec(code);
  if (routine) f.routines.set(norm(routine[1]), bodyOf(code, f.bodies));
  const table = CREATE_TABLE.exec(code);
  if (table) f.created.add(norm(table[1]));
  return routine || table ? [] : [...classify(code, f.created), ...calls(code, f, say)];
}

/** A dropped constraint added again later in the file is one `narrow`, at the add, which either statement's mark exempts. @param {Act[]} acts */
function paired(acts) {
  return acts.filter((a, i) => {
    const add = a.op === 'drop' && acts.slice(i + 1).find((b) => b.op === 'narrow' && b.table === a.table && b.constraint === a.constraint);
    if (add && !add.reason) add.reason = a.reason;
    return !add;
  });
}

/**
 * One migration's findings and what could not be read in it, each with its line. @param {string} text
 * @returns {{ findings: Act[], unanalysed: { line: number, why: string }[] }}
 */
function analyse(text) {
  const lexed = lex(text);
  const marks = attach(text, lexed);
  const unanalysed = [...lexed.problems];
  /** @type {FileState} */
  const f = { created: new Set(), routines: new Map(), bodies: lexed.bodies, reading: new Set() };
  const acts = lexed.statements.flatMap((st) => statementActs(st, f, (why) => unanalysed.push({ line: st.line, why })).map((a) => ({ ...a, line: st.line, reason: st.reason, what: st.code.replace(/\$body\d+\$/g, '$$…$$').slice(0, 80) })));
  return { findings: [...marks, ...paired(acts)], unanalysed };
}

/** @param {unknown} error */
const why = (error) => String(/** @type {any} */ (error)?.stderr || /** @type {any} */ (error)?.message || error).trim().split('\n')[0];

/** @param {string} file */
function jsonAt(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** @param {string} dir @param {Git} git @param {string} [base] @returns {{ added: string[], edited: string[], removed: string[] }} the branch's changes against `base`, from git */
function fromGit(dir, git, base = git(['merge-base', 'HEAD', 'origin/main']).trim()) {
  const fields = git(['diff', '--name-status', '-z', '--no-renames', base, '--', dir]).split('\0').filter(Boolean);
  /** @type {Record<string, string[]>} */
  const by = { A: [], M: [], T: [], D: [] };
  for (let i = 0; i + 1 < fields.length; i += 2) (by[fields[i][0]] ??= []).push(fields[i + 1]);
  const untracked = git(['ls-files', '-z', '--others', '--exclude-standard', '--', dir]).split('\0').filter(Boolean);
  return { added: [...by.A, ...untracked], edited: [...by.M, ...by.T], removed: by.D };
}

/**
 * The migrations the branch added, edited and removed: from the static context a cloud run uploads, else from git; or why
 * they are not known. @param {{ dir: string, context: string, git: Git }} options
 * @returns {{ added: string[], edited: string[], removed: string[] } | { unknown: string }}
 */
function changesOf({ dir, context, git }) {
  const data = jsonAt(context);
  const mine = (/** @type {unknown[]} */ list) => /** @type {string[]} */ (list.filter((f) => typeof f === 'string' && f.startsWith(`${dir}/`) && f.endsWith('.sql'))).sort();
  const only = (/** @type {{ added: unknown[], edited: unknown[], removed: unknown[] }} */ c) => ({ added: mine(c.added), edited: mine(c.edited), removed: mine(c.removed) });
  if (['files', 'added', 'removed'].every((k) => Array.isArray(data?.[k]))) return only({ added: data.added, edited: data.files.filter((/** @type {unknown} */ f) => !data.added.includes(f)), removed: data.removed });
  try {
    return only(fromGit(dir, git, data?.base?.mergeBase ?? undefined));
  } catch (error) {
    return { unknown: `the changed migrations are not known here: ${data ? 'the static context names no added files' : 'there is no static context'}, and git could not compare with ${data?.base?.mergeBase ?? 'origin/main'} (${why(error)})` };
  }
}

/** @param {Finding} f */
const resultOf = ({ rule, file, line, message, reason }) => ({
  ruleId: rule,
  level: 'error',
  message: { text: message },
  locations: [{ physicalLocation: { artifactLocation: { uri: encodeURI(file) }, region: { startLine: line } } }],
  ...(reason ? { suppressions: [{ kind: 'inSource', justification: reason }] } : {}),
});

/** @param {Finding[]} findings @param {string[]} problems what was not read: the run did not succeed */
const sarifOf = (findings, problems) => ({
  version: '2.1.0',
  $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
  runs: [
    {
      tool: { driver: { name: 'supabase-migrations', version: '1', rules: Object.entries(RULES).map(([id, text]) => ({ id, shortDescription: { text }, defaultConfiguration: { level: 'error' } })) } },
      invocations: [{ executionSuccessful: !problems.length, ...(problems.length ? { exitCodeDescription: problems.join('; ').slice(0, 1000), toolExecutionNotifications: problems.map((text) => ({ level: 'error', message: { text } })) } : {}) }],
      results: findings.map(resultOf),
    },
  ],
});

/** @param {string} root */
const gitIn = (root) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return /** @type {Git} */ ((args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }));
};

/**
 * The check of `dir`'s migrations in the tree at `root`, as a SARIF log. @param {{ root: string, dir: string, context?: string, git?: Git }} options
 */
export function check({ root, dir, context = CONTEXT, git = gitIn(root) }) {
  const changed = changesOf({ dir: path.posix.normalize(dir).replace(/^\.\//, '').replace(/\/+$/, ''), context, git });
  if ('unknown' in changed) return sarifOf([], [changed.unknown]);
  /** @type {Finding[]} */
  const findings = [...changed.edited.map((file) => ({ file, how: 'changed' })), ...changed.removed.map((file) => ({ file, how: 'removed' }))].map(({ file, how }) => ({ rule: 'immutable', file, line: 1, message: `${file} is merged and ${how} here: ${RULES.immutable}` }));
  const problems = [];
  for (const file of changed.added) {
    let text;
    try {
      text = fs.readFileSync(path.join(root, file), 'utf8');
    } catch (error) {
      problems.push(`${file}: it cannot be read (${why(error)})`);
      continue;
    }
    const { findings: found, unanalysed } = analyse(text);
    findings.push(...found.map((a) => ({ rule: a.rule, file, line: a.line ?? 1, message: a.rule === 'mark' ? `${a.what}: ${RULES.mark}` : `${RULES[/** @type {keyof RULES} */ (a.rule)]}: ${a.what}`, ...(a.reason ? { reason: a.reason } : {}) })));
    problems.push(...unanalysed.map((u) => `${file}:${u.line}: ${u.why}`));
  }
  return sarifOf(findings, problems);
}

/** @param {string[]} argv @returns {number} the exit code */
function main(argv) {
  if (argv.length !== 1 || argv[0].startsWith('-')) {
    console.error(USAGE);
    return 2;
  }
  process.stdout.write(`${JSON.stringify(check({ root: process.cwd(), dir: argv[0] }), null, 2)}\n`);
  return 0;
}

/** @param {string} file */
const real = (file) => (fs.existsSync(file) ? fs.realpathSync(file) : file);

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) process.exitCode = main(process.argv.slice(2));
