#!/usr/bin/env node
// A car's GitHub timestamps (and, once merged, its lines) into the journal; idempotent: each event's key is what it is about.
//   node rational-trains/quality/sync.mjs --pr 545 [--pr 547 ...] | --prs 545,547
// One line per PR on stdout, then a count; exit 1 when any PR was not synced, 2 with none named.
import { parseArgs } from 'node:util';

import { ghJson } from './gh.mjs';
import { LATE_COLUMNS, qualityOff, record, recordLate } from './record.mjs';
import { carIssueOf, syncRows } from './reviews.mjs';
import { recordRailgun } from './railgun.mjs';
import { developerRan } from './sessions.mjs';
import { carMaxCodeLines } from './pr-size.mjs';
import { goMarks } from '../train/gate-row.mjs';
import { armOf, configuredRoles, defaultsOf } from '../train/settings.mjs';
import { isMain } from '../cloud-reviewer/lib/main.mjs';

const QUERY = `query($owner: String!, $name: String!, $pr: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $pr) {
      number title state url createdAt mergedAt headRefName headRefOid baseRefName
      mergeCommit { oid }
      closingIssuesReferences(first: 20) { nodes { number url createdAt body parent { number body } } }
      commits(first: 100) { nodes { commit { oid committedDate } } }
    }
  }
}`;

const ISSUE_QUERY = `query($owner: String!, $name: String!, $issue: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $issue) { number url createdAt body parent { number body } } }
}`;

// A car shipped as several releases may close its issue by no keyword: its branch `feat/<issue>-`, else the title's trailing `(#issue)`.
export function namedIssue(node) {
  const branch = Number(String(node?.headRefName ?? '').match(/(?:^|\/)(\d+)-/)?.[1]);
  if (branch) return branch;
  const title = Number(String(node?.title ?? '').match(/\(#(\d+)\)\s*$/)?.[1]);
  return title || null;
}

// filter=all: GitHub's default lists only the latest run per name, and a later preview build would replace the release's live time.
export function fetchCar(pr, { gh = ghJson } = {}) {
  const repo = gh(['repo', 'view', '--json', 'owner,name']);
  const answer = gh(['api', 'graphql', '-f', `query=${QUERY}`, '-F', `owner=${repo.owner.login}`, '-F', `name=${repo.name}`, '-F', `pr=${Number(pr)}`]);
  const node = answer?.data?.repository?.pullRequest;
  if (!node) throw new Error(`no PR #${pr} on GitHub`);
  if (!(node.closingIssuesReferences?.nodes ?? []).length) {
    const named = namedIssue(node);
    if (named) {
// A number that is no issue leaves the car without one; it must not lose the PR's own row and events.
      try {
        const found = gh(['api', 'graphql', '-f', `query=${ISSUE_QUERY}`, '-F', `owner=${repo.owner.login}`, '-F', `name=${repo.name}`, '-F', `issue=${named}`]);
        node.namedIssue = found?.data?.repository?.issue ?? null;
      } catch {
        node.namedIssue = null;
      }
    }
  }
  const merge = node.mergeCommit?.oid;
  const checkRuns = merge ? (gh(['api', `repos/${repo.owner.login}/${repo.name}/commits/${merge}/check-runs?per_page=100&filter=all`])?.check_runs ?? []) : [];
  return { node, checkRuns };
}

// null when unreadable: the columns then say only what a line set, never a guess.
function settingsDefaults({ rolesImpl = configuredRoles } = {}) {
  try {
    return defaultsOf(rolesImpl());
  } catch {
    return null;
  }
}

// A refused RT_CAR_MAX_CODE_LINES costs the stamp, never the row.
export function capOf(capImpl = carMaxCodeLines, warn = (line) => process.stderr.write(`${line}\n`)) {
  try {
    return capImpl();
  } catch (error) {
    warn(`== quality data: RT_CAR_MAX_CODE_LINES not read (${String(error?.message ?? error).split('\n')[0]}): the row goes without its cap`);
    return null;
  }
}

export const LATE_CAR_COLUMNS = LATE_COLUMNS.cars;

/** #1739 §6: a fix car's arm by the marks its GO journalled (gate-row.mjs), never its issue's later lines; null when they cannot be read. */
export async function withGoArm(car, { goImpl = goMarks, env = process.env } = {}) {
  if (qualityOff(env) || car.set_bug_fix !== true || !car.car_issue) return car;
  try {
    return { ...car, set_locked_test: armOf(car.car_issue, { bugFix: true }, await goImpl(car.car_issue, car.train_issue)) };
  } catch {
    return { ...car, set_locked_test: null };
  }
}

export const recordCar = (car, events, { recordImpl = record, warn = (line) => process.stderr.write(`== quality data: ${line}\n`) } = {}) =>
  recordLate({ cars: [car], car_events: events }, { what: `PR #${car.pr}'s row`, recordImpl, warn });

// Never throws. Outside the developer's session the developer columns are null and cars_latest keeps an earlier row's.
/** @param {number | string} pr @param {{ gh?: typeof ghJson, recordImpl?: typeof record, source?: string, env?: NodeJS.ProcessEnv, defaultsImpl?: typeof settingsDefaults, ranImpl?: typeof developerRan, railgunImpl?: typeof recordRailgun, capImpl?: typeof carMaxCodeLines }} [opts] */
export async function syncPr(pr, { gh, recordImpl = record, source = 'sync', env = process.env, defaultsImpl = settingsDefaults, ranImpl = developerRan, railgunImpl = recordRailgun, capImpl = carMaxCodeLines } = {}) {
  try {
    const { node, checkRuns } = fetchCar(pr, { gh });
    let ran = null;
    try {
      ran = ranImpl({ env, car: carIssueOf(node)?.number ?? null });
    } catch {
      // A transcript that cannot be read says nothing: the row has no developer columns, never a guess.
    }
    const rows = syncRows(node, checkRuns, { source, defaults: await defaultsImpl(), ran, maxCodeLines: node.mergedAt ? null : capOf(capImpl) });
    const { events } = rows;
    const car = await withGoArm(rows.car, { env });
    const result = await recordCar(car, events, { recordImpl });
    const lines = await railgunImpl(node, { carIssue: car.car_issue, gh, recordImpl, env, source });
    return { ...result, pr: Number(pr), events: events.length, car, lines };
  } catch (error) {
// gh's own error line when it has one: a failed call's message repeats the whole GraphQL query.
    const message = String(String(error?.stderr ?? '').trim() || error?.message || error).replace(/\s+/g, ' ').trim().slice(0, 300);
    process.stderr.write(`== quality data: PR #${pr} not synced (${message}); nothing else is affected\n`);
    return { ok: false, pr: Number(pr), error: message };
  }
}

// Bounds the awaits, not gh (synchronous: the timer fires only between calls). A timed-out PR may finish in the background: writes are idempotent.
const PR_BUDGET_MS = 10 * 60_000;

export function withinBudget(work, ms, pr, { setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimer(() => resolve({ ok: false, pr: Number(pr), error: `did not finish within ${Math.round(ms / 1000)} s` }), ms);
  });
  return Promise.race([Promise.resolve(work), late]).finally(() => clearTimer(timer));
}

// Car row written but lines not is not synced: the close-out would read a half-written car as done.
export function syncLine(r) {
  const what = `car row and ${r?.events} events`;
  const why = (error) => String(error ?? 'no reason given').replace(/\s+/g, ' ').trim();
  if (!r?.ok) return { ok: false, line: `!! PR #${r?.pr}: not synced (${why(r?.error)})` };
  if (r.lines?.ok === false) return { ok: false, line: `!! PR #${r.pr}: ${what} written, its lines not (${why(r.lines.error)})` };
  if (r.skipped) return { ok: true, line: `== PR #${r.pr}: ${what} read, nothing written (RT_QUALITY_OFF=1)` };
  return { ok: true, line: `== PR #${r.pr}: ${what} written${r.lines?.written && Object.keys(r.lines.written).length ? ', and its lines' : ''}` };
}

// Its last line says how many were not synced, for a caller that pipes through `tail`.
export async function runSync(argv = process.argv.slice(2), { syncImpl = syncPr, budgetMs = PR_BUDGET_MS, out = (s) => process.stdout.write(s), err = (s) => process.stderr.write(s) } = {}) {
  const { values: a } = parseArgs({ args: argv, options: { pr: { type: 'string', multiple: true, default: [] }, prs: { type: 'string' } } });
  const named = [...a.pr, ...(a.prs ?? '').split(',')].map((n) => String(n).trim()).filter(Boolean);
  const bad = named.filter((n) => !/^[1-9]\d*$/.test(n));
  const prs = named.map(Number);
  if (!prs.length || bad.length) {
    err(`${bad.length ? `sync.mjs: not a PR number: ${bad.join(', ')}\n` : ''}usage: sync.mjs --pr N [--pr M ...] | --prs N,M\n`);
    return 2;
  }
  let failed = 0;
  for (const pr of prs) {
    const said = syncLine(await withinBudget(syncImpl(pr), budgetMs, pr));
    if (!said.ok) failed += 1;
    out(`${said.line}\n`);
  }
  out(failed ? `sync.mjs: ${failed} of ${prs.length} PRs not synced (exit 1)\n` : `sync.mjs: ${prs.length} of ${prs.length} PRs synced\n`);
  return failed ? 1 : 0;
}

// No top-level await: a run that ends with the work still pending says so and fails, instead of node exiting 0 or 13 in silence.
if (isMain(import.meta.url)) {
  let done = false;
  process.on('exit', (code) => {
    if (done || code !== 0) return;
    process.stderr.write('sync.mjs: stopped before it finished: a promise never settled (exit 1)\n');
    process.exitCode = 1;
  });
// Code set, not forced: process.exit() can cut off what a full stdout pipe still holds; only a timed-out PR is cut after 5 s.
  const end = (code) => {
    done = true;
    process.exitCode = code;
    setTimeout(() => process.exit(code), 5_000).unref();
  };
  runSync().then(end, (error) => {
    process.stderr.write(`sync.mjs: ${error?.message ?? error} (exit 1)\n`);
    end(1);
  });
}
