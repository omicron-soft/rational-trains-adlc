// @ts-check
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { ConfigError, isDeployment } from './settings.mjs';

export const LABEL_PREFIX = 'software.omicron.rational-trains';
export const KINDS = Object.freeze(['dispatcher', 'watchdog', 'hub']);
export const PROCESS_TYPES = Object.freeze(['Background', 'Standard', 'Adaptive', 'Interactive']);
export const NOT_OURS = 'not one of ours: reinstall it';

/** @param {string} kind @param {string | null} [deployment] null the first deployment's */
export function labelOf(kind, deployment = null) {
  if (!KINDS.includes(kind)) throw new Error(`a LaunchAgent is a ${KINDS.join(' or a ')}, not ${JSON.stringify(kind)}`);
  if (deployment == null) return `${LABEL_PREFIX}.${kind}`;
  if (!isDeployment(deployment)) throw new ConfigError(`a deployment is a short name (rational-delivery), not ${JSON.stringify(String(deployment).slice(0, 80))}`, 'RT_DEPLOYMENT');
  return `${LABEL_PREFIX}.${kind}.${deployment}`;
}

/** @param {string} home @param {string} label */
export const agentFile = (home, label) => path.join(home, 'Library', 'LaunchAgents', `${label}.plist`);

/**
 * @typedef {{ label: string, program: string[], env?: Record<string, string>, minutes?: number[], interval?: number, log?: string,
 *   abandonProcessGroup?: boolean, processType?: string, runAtLoad?: boolean, keepAlive?: boolean }} Agent  runAtLoad and keepAlive: a service (#2011), started at its load and again after any exit
 */

const FIELDS = ['label', 'program', 'env', 'minutes', 'interval', 'log', 'abandonProcessGroup', 'processType', 'runAtLoad', 'keepAlive'];
/** @type {(v: unknown) => boolean} */
const isText = (v) => typeof v === 'string' && v !== '';

/** @param {Record<string, unknown>} a @returns {string | null} */
function faultOf(a) {
  const extra = Object.keys(a).find((k) => !FIELDS.includes(k));
  if (extra) return `${extra} is not a LaunchAgent field here`;
  if (!isText(a.label) || !/^[A-Za-z0-9._-]+$/.test(String(a.label))) return 'the label is letters, digits, ., _ and -';
  if (!Array.isArray(a.program) || !a.program.length || !a.program.every(isText)) return 'the program is a list of words';
  if (a.env !== undefined && (typeof a.env !== 'object' || a.env === null || !Object.values(a.env).every((v) => typeof v === 'string'))) return 'env is names to strings';
  if (a.minutes !== undefined && (!Array.isArray(a.minutes) || !a.minutes.length || !a.minutes.every((m) => Number.isInteger(m) && m >= 0 && m <= 59))) return 'minutes are 0 to 59';
  if (a.interval !== undefined && !(Number.isInteger(a.interval) && Number(a.interval) > 0)) return 'the interval is whole seconds';
  if (a.log !== undefined && !isText(a.log)) return 'the log is a path';
  if (a.abandonProcessGroup !== undefined && typeof a.abandonProcessGroup !== 'boolean') return 'abandonProcessGroup is true or false';
  if (a.processType !== undefined && !PROCESS_TYPES.includes(String(a.processType))) return `the process type is one of ${PROCESS_TYPES.join(', ')}`;
  return serviceFault(a);
}

/** #2011: a service, kept alive and run at its load, has no schedule. @param {Record<string, unknown>} a @returns {string | null} */
function serviceFault(a) {
  for (const k of ['runAtLoad', 'keepAlive']) if (a[k] !== undefined && typeof a[k] !== 'boolean') return `${k} is true or false`;
  if (a.keepAlive && (a.minutes !== undefined || a.interval !== undefined)) return 'a kept-alive service runs on no schedule';
  if (a.runAtLoad && !a.keepAlive) return 'only a kept-alive service runs at its load: a scheduled agent waits for its time';
  return null;
}

const HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n';
const TAIL = '</plist>\n';
/** @type {Record<string, string>} */
const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const UNESCAPED = Object.fromEntries(Object.entries(ENTITIES).map(([c, e]) => [e, c]));

/** @param {string} text */
function escaped(text) {
  // XML 1.0 has no form for these, and a reader turns \r into \n.
  if (/[\u0000-\u0008\u000b-\u001f]/.test(text)) throw new Error(`a LaunchAgent's string holds a control character: ${JSON.stringify(text.slice(0, 80))}`);
  return text.replace(/[&<>"']/g, (c) => ENTITIES[c]);
}

/** @param {unknown} value @param {string} indent @returns {string} */
function rendered(value, indent) {
  if (typeof value === 'string') return `${indent}<string>${escaped(value)}</string>\n`;
  if (typeof value === 'boolean') return `${indent}<${value}/>\n`;
  if (typeof value === 'number') return `${indent}<integer>${value}</integer>\n`;
  const inner = `${indent}\t`;
  if (Array.isArray(value)) return `${indent}<array>\n${value.map((v) => rendered(v, inner)).join('')}${indent}</array>\n`;
  const pairs = Object.entries(/** @type {object} */ (value)).map(([k, v]) => `${inner}<key>${escaped(k)}</key>\n${rendered(v, inner)}`);
  return `${indent}<dict>\n${pairs.join('')}${indent}</dict>\n`;
}

/** The plist's bytes depend on the agent alone: env sorted, RunAtLoad false but for a service's. @param {Agent} agent */
export function renderAgent(agent) {
  const fault = faultOf(agent);
  if (fault) throw new Error(`renderAgent: ${fault}`);
  const { label, program, env, minutes, interval, log, abandonProcessGroup, processType, runAtLoad, keepAlive } = agent;
  /** @type {Record<string, unknown>} */
  const plist = { Label: label, ProgramArguments: program };
  if (env && Object.keys(env).length) plist.EnvironmentVariables = Object.fromEntries(Object.entries(env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  if (minutes) plist.StartCalendarInterval = minutes.map((Minute) => ({ Minute }));
  if (interval !== undefined) plist.StartInterval = interval;
  if (log !== undefined) Object.assign(plist, { StandardOutPath: log, StandardErrorPath: log });
  plist.RunAtLoad = runAtLoad ?? false;
  if (keepAlive !== undefined) plist.KeepAlive = keepAlive;
  if (abandonProcessGroup !== undefined) plist.AbandonProcessGroup = abandonProcessGroup;
  if (processType !== undefined) plist.ProcessType = processType;
  return `${HEAD}${rendered(plist, '')}${TAIL}`;
}

const TOKEN = /\s*(?:<(key|string|integer)>([^<]*)<\/\1>|<(\/?)(dict|array)>|<(true|false|dict|array)\/>)/y;

/** @param {string} body */
function parsedPlist(body) {
  /** @type {RegExpExecArray[]} */
  const tokens = [];
  for (let at = 0; at < body.length; at = TOKEN.lastIndex) {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(body);
    if (!m) throw new Error('outside the subset');
    tokens.push(m);
  }
  let i = 0;
  const text = (/** @type {string} */ s) =>
    s.replace(/&[a-z]*;?/g, (e) => {
      if (!(e in UNESCAPED)) throw new Error(`entity ${e}`);
      return UNESCAPED[e];
    });
  const key = () => {
    if (tokens[i]?.[1] !== 'key') throw new Error('a key was expected');
    return text(tokens[i++][2]);
  };
  /** @returns {unknown} */
  const value = () => {
    const [, leaf, content, close, open, empty] = tokens[i++] ?? [];
    if (leaf === 'string') return text(content);
    if (leaf === 'integer' && /^-?\d+$/.test(content)) return Number(content);
    if (empty) return { true: true, false: false, dict: {}, array: [] }[empty];
    if (open && !close) {
      const items = [];
      while (tokens[i] && !(tokens[i][3] && tokens[i][4] === open)) items.push(open === 'array' ? value() : [key(), value()]);
      if (!tokens[i++]) throw new Error(`no </${open}>`);
      return open === 'array' ? items : Object.fromEntries(/** @type {[string, unknown][]} */ (items));
    }
    throw new Error('a value was expected');
  };
  const top = value();
  if (i !== tokens.length) throw new Error('more than one value');
  return /** @type {Record<string, any>} */ (top);
}

/** Its own subset only, byte for byte as renderAgent writes it. @param {string} text @returns {Agent | null} null: NOT_OURS */
export function readAgent(text) {
  if (!text.startsWith(HEAD) || !text.endsWith(TAIL)) return null;
  try {
    const p = parsedPlist(text.slice(HEAD.length, -TAIL.length).trimEnd());
    const agent = Object.fromEntries(
      Object.entries({
        label: p.Label,
        program: p.ProgramArguments,
        env: p.EnvironmentVariables,
        minutes: p.StartCalendarInterval?.map((/** @type {Record<string, unknown>} */ d) => d.Minute),
        interval: p.StartInterval,
        log: p.StandardOutPath,
        abandonProcessGroup: p.AbandonProcessGroup,
        processType: p.ProcessType,
        runAtLoad: p.RunAtLoad === true ? true : undefined,
        keepAlive: p.KeepAlive,
      }).filter(([, v]) => v !== undefined),
    );
    return renderAgent(/** @type {Agent} */ (agent)) === text ? /** @type {Agent} */ (agent) : null;
  } catch {
    return null;
  }
}

/**
 * #2127: any valid plist of the subset, whatever its prolog, spacing or key order, as a person's editor or plutil leaves it;
 * throws what it cannot read. Never a plist to load: readAgent's round trip guards that.
 * @param {string} text @returns {Agent}
 */
export function looseAgent(text) {
  const body = /<plist\b[^>]*>([\s\S]*)<\/plist>\s*$/.exec(text)?.[1];
  if (body == null) throw new Error('no <plist> element');
  const p = parsedPlist(body.trim());
  // A calendar entry with an hour, a day or a weekday is no hourly schedule: NaN, which no minute equals.
  const minutes = p.StartCalendarInterval?.map((/** @type {Record<string, unknown>} */ d) => (Object.keys(d).join() === 'Minute' ? d.Minute : NaN));
  return /** @type {Agent} */ ({ label: p.Label, program: p.ProgramArguments, env: p.EnvironmentVariables, minutes, log: p.StandardOutPath });
}

/** The dispatcher's SCHEDULE shapes only, `a-59/b * * * *` and `a,b,c * * * *`; any other throws, never a guess. @param {string} cron */
export function minutesOf(cron) {
  const refused = () => new Error(`launchd reads a cron of the shapes a-59/b * * * * or a,b,c * * * *, not ${JSON.stringify(cron)}`);
  const [minute, ...rest] = String(cron).trim().split(/\s+/);
  if (rest.length !== 4 || rest.some((f) => f !== '*')) throw refused();
  const step = /^(\d{1,2})-(\d{1,2})\/(\d{1,2})$/.exec(minute);
  /** @type {number[]} */
  let minutes = [];
  if (step) {
    const [from, to, by] = step.slice(1).map(Number);
    if (from > to || to > 59 || by < 1) throw refused();
    for (let m = from; m <= to; m += by) minutes.push(m);
  } else if (/^\d{1,2}(?:,\d{1,2})*$/.test(minute)) minutes = [...new Set(minute.split(',').map(Number))].sort((a, b) => a - b);
  if (!minutes.length || minutes.some((m) => m > 59)) throw refused();
  return minutes;
}

/**
 * The installed agents of a kind, every deployment's; one of the prefix that does not read back is `agent: null` with its reason.
 * @param {string} home @param {string} kind
 */
export function agentsOf(home, kind) {
  const first = labelOf(kind);
  const dir = path.dirname(agentFile(home, first));
  const labels = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).flatMap((name) => (name.endsWith('.plist') ? [name.slice(0, -'.plist'.length)] : []));
  return labels.sort().flatMap((label) => {
    const deployment = label === first ? null : label.startsWith(`${first}.`) ? label.slice(first.length + 1) : undefined;
    if (deployment === undefined || (deployment !== null && !isDeployment(deployment))) return [];
    const file = agentFile(home, label);
    let agent = null;
    try {
      agent = readAgent(fs.readFileSync(file, 'utf8'));
    } catch {
      // Unreadable reads as not ours.
    }
    return [agent?.label === label ? { label, deployment, file, agent } : { label, deployment, file, agent: null, reason: NOT_OURS }];
  });
}

/** @typedef {{ status: number | null, stdout?: string, stderr?: string, error?: Error }} RunResult */
/** @typedef {(command: string, args: string[]) => RunResult} Run */

/** @type {Run} */
export const runCommand = (command, args) => spawnSync(command, args, { encoding: 'utf8' });

export function guiDomain() {
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error('launchd: this platform has no uid');
  return `gui/${uid}`;
}

/** @param {RunResult} r */
const said = (r) => `${r.stderr ?? ''}\n${r.stdout ?? ''}`.trim().split('\n')[0];

/** @param {Run} run @param {string[]} args @param {string[]} [lines] */
function launchctl(run, args, lines = []) {
  lines.push(`launchctl ${args.join(' ')}`);
  const r = run('launchctl', args);
  if (r.error || r.status === null) throw new Error(`launchctl ${args[0]} could not run: ${r.error?.message ?? 'killed by a signal'}`);
  return r;
}

/** @param {string[]} args @param {RunResult} r */
const failed = (args, r) => new Error(`launchctl ${args.join(' ')} exited ${r.status}: ${said(r)}`);

/** @param {Run} run @param {string} target @param {string[]} lines */
function bootout(run, target, lines) {
  const r = launchctl(run, ['bootout', target], lines);
  if (r.status === 0) return;
  if (r.status !== 3 && r.status !== 113 && !/No such process|Could not find|not loaded/i.test(said(r))) throw failed(['bootout', target], r);
  lines[lines.length - 1] += ': nothing to unload';
}

/** @param {number} ms */
const sleep = (ms) => ms > 0 && Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Enables before bootstrap: launchd refuses to bootstrap a disabled job (#189). Bootstrap is tried 3 times, a bootout's job may still be leaving.
 * "Already there" is the same bytes at 0644 and the job loaded, so a load that failed half way is done again.
 * Boots out before the write: new bytes on disk always mean the old job is gone, so a failed bootout reads as not there (#269).
 * @param {{ home: string, label: string, text: string, run?: Run, dry?: boolean, pause?: number }} o
 * @returns {string[]}
 */
export function loadAgent({ home, label, text, run = runCommand, dry = false, pause = 1000 }) {
  if (readAgent(text)?.label !== label) throw new Error(`loadAgent: the text is not ${label}'s agent as renderAgent writes it`);
  const file = agentFile(home, label);
  const [domain, dir] = [guiDomain(), path.dirname(file)];
  const target = `${domain}/${label}`;
  const there = fs.statSync(file, { throwIfNoEntry: false });
  if (there && (there.mode & 0o777) === 0o644 && fs.readFileSync(file, 'utf8') === text && launchctl(run, ['print', target]).status === 0) return [`already there: ${file}`];
  if (dry) return [`launchctl bootout ${target}`, `mkdir -p ${dir}`, `write ${file} (0644)`, `launchctl enable ${target}`, `launchctl bootstrap ${domain} ${file}`];
  const lines = /** @type {string[]} */ ([]);
  bootout(run, target, lines);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, text, { mode: 0o644 });
    // launchd refuses a group- or world-writable plist, and the umask may leave other bits.
    fs.chmodSync(tmp, 0o644);
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  lines.push(`mkdir -p ${dir}`, `write ${file} (0644)`);
  const enabled = launchctl(run, ['enable', target], lines);
  if (enabled.status !== 0) throw failed(['enable', target], enabled);
  for (let attempt = 1; ; attempt++) {
    const r = launchctl(run, ['bootstrap', domain, file], lines);
    if (r.status === 0) return lines;
    if (attempt === 3 || (r.status !== 5 && r.status !== 37)) throw failed(['bootstrap', domain, file], r);
    sleep(pause);
  }
}

/** @param {{ home: string, label: string, run?: Run }} o @returns {string[]} */
export function unloadAgent({ home, label, run = runCommand }) {
  const lines = /** @type {string[]} */ ([]);
  bootout(run, `${guiDomain()}/${label}`, lines);
  const file = agentFile(home, label);
  fs.rmSync(file, { force: true });
  lines.push(`removed ${file}`);
  return lines;
}

/** @param {string} text */
const escapedRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `disabled` is how Login Items' "Allow in the Background" switched off shows: `=> disabled`, or `=> true` on older macOS.
 * @param {{ label: string, run?: Run }} o
 * @returns {{ loaded: boolean, state: string | null, lastExit: number | null, disabled: boolean }}
 */
export function agentState({ label, run = runCommand }) {
  const domain = guiDomain();
  const printed = launchctl(run, ['print', `${domain}/${label}`]);
  const loaded = printed.status === 0;
  const out = loaded ? String(printed.stdout ?? '') : '';
  const exit = /^\s*last exit code = (-?\d+)/m.exec(out);
  const listed = launchctl(run, ['print-disabled', domain]);
  if (listed.status !== 0) throw failed(['print-disabled', domain], listed);
  return {
    loaded,
    state: /^\s*state = (.+)$/m.exec(out)?.[1].trim() ?? null,
    lastExit: exit ? Number(exit[1]) : null,
    disabled: new RegExp(`^\\s*"${escapedRe(label)}" => (?:true|disabled)\\s*$`, 'm').test(String(listed.stdout ?? '')),
  };
}
