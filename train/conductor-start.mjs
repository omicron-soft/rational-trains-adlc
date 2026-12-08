// A train's roles, Claude account and release at its conductor's start, the start after a freed lock (#1781), and a
// start by hand past a red signal (startByHand); docs/designs/train-dispatcher.md has the rules.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { firstLine, quote, runner } from './command-result.mjs';
import { ghOrNull, makeUpRefusal } from './plan-check.mjs';
import { CODEX_DEFAULT, DEFAULT_EXECUTOR, executorModel, settingsOf, trainAccount, trainLines } from './settings.mjs';
import { accountsOf, cacheKey, unsetAccount } from './usage.mjs';
import { signedIn } from '../lib/claude-login.mjs';
import { config as deployment } from '../lib/config.mjs';
import { accessName, API_KEY, claudeAccess, ownVersion } from '../lib/settings.mjs';
import { prompt } from '../lib/prompts.mjs';
import { utcMinute } from '../lib/time.mjs';
import { systemPrefix } from '../lib/system-root.mjs';

const LOADER = fileURLToPath(new URL('../lib/settings.mjs', import.meta.url));
/** RT_CLAUDE_ACCESS by the tick's own loader; a stand-in with no env is the subscription. @param {{ env?: NodeJS.ProcessEnv }} c */
const tickAccess = (c) => (c.env ? claudeAccess(settingsOf(c.env)) : 'subscription');
export const onKey = (c) => tickAccess(c) === API_KEY;
/** The loader's call as claude's key helper, never an env key: an interactive claude asks about one, and the dispatcher answers No: rt#206 */
export const KEY_HELPER = `${quote(process.execPath)} ${quote(LOADER)} ANTHROPIC_API_KEY`;
export const keyFlags = (c) => (onKey(c) ? ['--settings', JSON.stringify({ apiKeyHelper: KEY_HELPER })] : []);
/** Every provider or credential the login shell exports is dropped, config.mjs's PROVIDER_ENV: another one outranks the key helper. */
export const shellLine = (c) => (onKey(c) ? 're="^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH|AWS_BEARER_TOKEN_BEDROCK)"; for v in $(compgen -e); do [[ $v =~ $re ]] && unset "$v"; done; exec "$0" "$@"' : 'exec "$0" "$@"');

/** @param {string | null | undefined} account @param {number} timeout */
export function gateFor(c, run, n, account, timeout) {
  const weekly = run(c.signal[0], [...c.signal.slice(1), '--weekly-window', String(n)], { timeout: 60_000 });
  return run(c.gate[0], [...c.gate.slice(1), ...(account ? ['--account', account] : [])], { timeout, env: { GATE_SOURCE: 'dispatcher', ...(weekly.status === 0 && weekly.stdout.trim() === 'ignored' ? { GATE_WEEKLY_RESERVE_PCT: '0' } : {}) } });
}

const USAGE = fileURLToPath(new URL('./usage.mjs', import.meta.url));

/**
 * The model is chosen per train, never per car; a refused line stops the start, never a default in its place. A Codex
 * train's **Developer model:** is its driver's, and the conductor's Claude subagents keep theirs (#1736).
 */
export function trainRoles(c, body, n) {
  const { set, refused } = trainLines(body, Number(n));
  const asked = trainAccount(body, Number(n));
  const executor = set.developerExecutor ?? DEFAULT_EXECUTOR;
  const roles = { ...c.roles, from: {}, account: asked.set.claudeAccount ?? null };
  refused.push(...asked.refused);
  if (set.conductorModel) {
    roles.conductorModel = set.conductorModel;
    roles.from.conductorModel = Number(n);
  }
  if (executor !== DEFAULT_EXECUTOR) {
    const fit = executorModel(executor, set.developerModel, Number(n));
    if (fit.refused) refused.push(fit.refused);
    Object.assign(roles, { developerExecutor: executor, developerModel: fit.model });
    if (set.developerModel) roles.from.developerModel = Number(n);
  } else if (set.developerModel) {
    roles.subagentModel = set.developerModel;
    roles.from.subagentModel = Number(n);
  }
  return { roles, refused };
}

/** @param {string} model */
const modelWords = (model) => (model === CODEX_DEFAULT ? 'the default model of the driver (CODEX_MODEL)' : model);
/** #1736: a Claude train's start prompt is the one it always was. @param {number} n */
export const executorPrompt = (n, r) => (r.developerExecutor === 'codex' ? ` ${prompt('conductor/executor', { n: String(n), rt: systemPrefix(), model: modelWords(r.developerModel), subagentModel: r.subagentModel })}` : '');
/** @param {string} line where the model came from, as the start comment says it */
export const executorSaid = (r, line) => (r.developerExecutor === 'codex' ? `, on Codex through its driver, on ${r.developerModel === CODEX_DEFAULT ? 'its default model (CODEX_MODEL)' : `\`${r.developerModel}\``}${line} (the **Developer executor:** line, #1736)` : '');

/** #1781: the release the dispatcher's worktree holds, which a conductor started now runs on; none said without that worktree. @param {string} worktree */
export function onRelease(worktree) {
  if (!fs.existsSync(worktree)) return '';
  return ` on release ${ownVersion(path.join(worktree, systemPrefix(), 'VERSION')) ?? 'unknown (no VERSION read)'}`;
}

/**
 * #1781: the tick that freed the lock starts no train; the tick it kicks activates first, with no train in the lock.
 * @param {number | undefined} freed @param {number} n @param {{ dry: boolean, kick: (why: string) => { kicked: boolean, text: string }, start: () => string }} o
 * @returns {string[]}
 */
export function startAfterLock(freed, n, { dry, kick, start }) {
  if (!freed) return [start()];
  if (dry) return [`#${n} would wait for the activation, which a tick this one kicks runs before it starts #${n} as follows (#1781)`, start()];
  const k = kick(`kicked by the tick that freed #${freed}'s lock, to run the activation before #${n} starts (#1781)`);
  return [`#${n} waits for the activation: this tick freed #${freed}'s lock, and ${k.kicked ? `the tick it kicked activates main's release, then starts #${n}` : `${k.text}, so the next tick does`} (#1781)`];
}

/** @typedef {{ name: string, dir: string }} Account */
/** @typedef {{ accounts: Account[], account: Account | null, why: string, unsigned: string[] }} Choice */

const isHome = (c, a) => cacheKey(a, c.env) == null;
const tilde = (c, dir) => (dir.startsWith(`${c.home}/`) ? `~${dir.slice(c.home.length)}` : dir);
const resumeLine = (c, a) => `${a && !isHome(c, a) ? `CLAUDE_CONFIG_DIR=${tilde(c, a.dir)} ` : ''}claude`;
/** Unset for the home's ~/.claude, never inherited: the runner drops an undefined value. @returns {Record<string, string | undefined> | null} */
export const configDirOf = (c, a) => (a ? { CLAUDE_CONFIG_DIR: isHome(c, a) ? undefined : a.dir } : null);
/** `unset` goes right after `env` (its options precede the assignments). @returns {{ unset: string[], set: string[] }} */
export function envWords(c, a) {
  const each = Object.entries({ ...configDirOf(c, a), ANTHROPIC_API_KEY: undefined });
  return { unset: each.filter(([, v]) => v === undefined).flatMap(([k]) => ['-u', k]), set: each.filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${v}`) };
}

/**
 * Null unless the line's account could start it (listed, signed in).
 * @param {string} body
 * @param {number} n
 * @param {NodeJS.ProcessEnv} env
 * @returns {string | null}
 */
export function lineAccount(body, n, env) {
  const asked = trainAccount(body, Number(n)).set.claudeAccount;
  if (asked == null) return null;
  try {
    if (onKey({ env })) return null;
    const accounts = accountsOf(env);
    const a = accounts.length > 1 ? accounts.find((x) => x.name === asked) : null;
    return a && signedIn(a, { env }) ? a.name : null;
  } catch {
    return null;
  }
}

/** @returns {Choice | null} */
function chooseAccount(c, run) {
  if (onKey(c)) return null;
  const accounts = accountsOf(c.env);
  if (accounts.length < 2) return null;
  const signed = accounts.filter((a) => signedIn(a, { env: c.env }));
  const unsigned = accounts.filter((a) => !signed.includes(a)).map((a) => a.name);
  if (signed.length < 2) return { accounts, account: signed[0] ?? null, why: signed.length ? 'the only one signed in' : 'none is signed in', unsigned };
  const best = run(process.execPath, [USAGE, '--best'], { timeout: 120_000, env: { RT_CLAUDE_ACCOUNTS: signed.map((a) => `${a.name}=${a.dir}`).join(','), GATE_USAGE_SOURCE: 'dispatcher' } });
  const [first = '', ...each] = String(best.stdout ?? '').trim().split('\n');
  const room = best.status === 0 ? signed.find((a) => a.name === first.trim()) : null;
  const fallback = unsetAccount(signed, c.env);
  return { accounts, account: room ?? fallback, why: `${room ? 'the most weekly window left' : `${first.replace(/^\? /, '') || firstLine(best)}: the default`}${each.length ? ` (${each.join('; ')})` : ''}`, unsigned };
}

/** @param {string[]} steps */
export function choiceOf(c, run, steps) {
  try {
    return chooseAccount(c, run);
  } catch (error) {
    steps.push(`no Claude account chosen: ${String(error?.message ?? error).split('\n')[0].slice(0, 160)}`);
    return null;
  }
}

/** @param {Choice | null} chosen @param {string | null} asked */
export function accountOf(c, run, n, chosen, asked) {
  const on = pick(c, run, n, chosen, asked);
  return on.stop || on.wait ? on : { ...on, said: { ...accountSaid(c, on, chosen), access: `Claude access: ${accessName(tickAccess(c))}` } };
}

/** @returns {{ account?: Account | null, how?: string | null, stop?: string, wait?: string }} */
function pick(c, run, n, chosen, asked) {
  if (asked == null || onKey(c)) return { account: chosen?.account ?? null, how: chosen?.why ?? null };
  const line = `#${n}'s **Claude account:** line names \`${asked}\``;
  let accounts;
  try {
    accounts = chosen?.accounts ?? accountsOf(c.env);
  } catch (error) {
    return { stop: `${line}, and RT_CLAUDE_ACCOUNTS could not be read (${String(error?.message ?? error).split('\n')[0].slice(0, 160)})` };
  }
  const a = accounts.find((x) => x.name === asked);
  if (!a) return { stop: `${line}, which RT_CLAUDE_ACCOUNTS does not list (${accounts.map((x) => x.name).join(', ')})` };
  if (!signedIn(a, { env: c.env })) return { stop: `${line}, whose folder has no credentials: it is signed in by hand (docs/designs/train-dispatcher.md)` };
  const gated = (chosen?.account ?? unsetAccount(accounts, c.env)).name;
  if (a.name !== gated) {
    const gate = gateFor(c, run, n, a.name, 180_000);
    const verdict = String(gate.stdout ?? '').match(/^GATE: .*$/m)?.[0] ?? firstLine(gate);
    if (verdict !== 'GATE: GO') return { wait: `the gate for #${n}'s account \`${a.name}\` says ${verdict}` };
  }
  return { account: a, how: `#${n}'s **Claude account:** line` };
}

/** @param {{ account?: Account | null, how?: string | null }} on @param {Choice | null} chosen */
function accountSaid(c, on, chosen) {
  const a = on.account;
  const unsigned = chosen?.unsigned?.length ? `Not signed in, so never chosen: ${chosen.unsigned.map((x) => `\`${x}\``).join(', ')} (no credentials in its folder; the train dispatcher's page has the sign-in step).` : '';
  if (!a) return { step: null, lock: {}, push: '', byHand: '', comment: unsigned ? `\n\n${unsigned}` : '' };
  return {
    step: `on the Claude account ${a.name} (${on.how})`,
    lock: { account: a.name, resume: resumeLine(c, a) },
    push: `, Claude account ${a.name}`,
    byHand: ` in \`${resumeLine(c, a)}\`, its account ${a.name}`,
    comment: `\n\nOn the Claude account \`${a.name}\` (${on.how}; #1778); a conductor resumed by hand runs on it: \`${resumeLine(c, a)}\`.${unsigned ? ` ${unsigned}` : ''}`,
  };
}

export const NEVER_PAST = ['G', '1'];
const item = (x) => `${x.id}. ${x.text}`;

export const pastRedComment = (n, red, now) =>
  `🚦 **Started by hand past a red signal** at ${utcMinute(now)}: \`dispatch.sh --start ${n}\` (#1873), a person's command in manual mode. Only the signal's verdict was skipped: the start was the dispatcher's own (the state, the roles, the account and its gate, the plan, the lock). Red when it started:\n\n${red.map((x) => `- ${item(x)}`).join('\n')}\n\n<sub>\`${systemPrefix()}train/dispatch.sh --start\`; \`docs/designs/train-dispatcher.md\` has when it is allowed.</sub>`;

/** Refused unless the signal judges N red with its go ticked and no train running; then dispatch.mjs's own start(). @returns {{ ok: boolean, text: string }} */
export function startByHand(c, n, d, { run = runner, now = new Date(), notify = (m, about) => d.notifyCmd(m, { ...about, env: c.env }), sleep = d.sleep, repo = null, makeUp = (t) => makeUpRefusal(t, { spawn: run }) } = {}) {
  const steps = [];
  const said = (light, text, ok = false) => {
    const line = [text, ...steps].join('; ');
    d.writeLog(c, d.logLine(now, n, light, 'by hand (--start)', line));
    return { ok, text: line };
  };
  const f = d.filesOf(c);
  if (fs.existsSync(f.paused)) return said(null, 'not started: the dispatcher is paused (--resume first)');
  if (fs.existsSync(f.lock)) return said(null, `not started: the lock ${f.lock} is held, and one train runs at a time (--status shows it)`);
  const chosen = choiceOf(c, run, steps);
  const r = run(c.signal[0], [...c.signal.slice(1), '--json'], { timeout: 15 * 60_000, env: configDirOf(c, chosen?.account) });
  let sig = null;
  try {
    sig = JSON.parse(String(r.stdout ?? '').trim().split('\n').at(-1));
  } catch {
    sig = null;
  }
  if (!sig?.outcome || sig.outcome === 'error') return said(null, `not started: the signal could not be read (${sig?.line ?? firstLine(r)})`);
  // A red Ambulance behind a red train is the signal's `also`: it may go past its own red too.
  const ambulance = sig.outcome === 'red' && sig.also?.train === n;
  if (sig.train !== n && !ambulance) return said(sig.signal, `not started: the signal judges ${sig.train == null ? 'no ready train' : `#${sig.train}`}, not #${n} (${sig.line})`);
  if (sig.outcome !== 'red') return said(sig.signal, `not started: the signal is ${sig.outcome} for #${n}, so a tick starts it (--kick for one now)`);
  const red = (ambulance ? sig.also.failing : sig.failing) ?? [];
  const held = red.filter((x) => NEVER_PAST.includes(x.id));
  if (held.length) return said(sig.signal, `not started: ${held.map(item).join('; ')} (never started past)`);
  const refused = makeUp(n);
  if (refused) return said(sig.signal, `not started: ${refused}`);
  let planOn = null;
  const step = d.start(c, run, notify, n, sig.signal, { dry: false, now, sleep, repo: () => (planOn ??= repo ?? d.planRepo(c, run, true)), chosen });
  if (!step.startsWith('STARTED')) return said(sig.signal, step);
  const posted = ghOrNull(c.gh, run, ['issue', 'comment', String(n), '--repo', deployment().repo, '--body-file', '-'], pastRedComment(n, red, now)) != null;
  return said(sig.signal, `${step}; past the red: ${red.map((x) => x.id).join(', ')}${posted ? '' : ' (the comment naming them was not posted)'}`, true);
}
