// Usage: node rational-trains/quality/write-test-run.mjs --report <dir> --run <folder> [--uploaded 0|1] [--selection <file>] [--inbox <spec>]
//        node rational-trains/quality/write-test-run.mjs --cache <file>   (cloud-test.sh, after the build: exit code, cost, wall time)
// Never changes a run's verdict: any failure is one warning line, exit 0.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { withCarIssue, writesCarIssue } from '../lib/car-issue.mjs';
import { config } from '../lib/config.mjs';
import { putResult } from '../lib/inbox.mjs';
import { envelope } from '../lib/result-file.mjs';
import { ownProvenance } from '../lib/provenance.mjs';
import { rtVersion } from '../lib/version.mjs';
import { append, gcloudToken, metadataToken } from './journal.mjs';
import { record } from './record.mjs';
import { refreshTrainStatus } from './refresh.mjs';
import { eventRow } from './reviews.mjs';
import { CHANGED_COVERAGE_COLUMNS, coverageRows, CPU_COLUMNS, fileRows, GATE_COLUMNS, junitRows, RETRIED_COLUMNS, runRow, SCOPE_COLUMNS, staticRows, SURVEY_COLUMNS, wrapperRow } from './testRuns.mjs';
import { readCoverage } from '../ci/coverage.mjs';
import { measuredSources } from '../ci/static/crapper.mjs';
import { ROOT } from '../ci/static/ratchet.mjs';
import { profileOf, readJunit } from '../ci/junit.mjs';
import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { ghText } from './gh.mjs';

const say = (line) => console.log(`== quality data: ${line}`);
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

export function prOf(branch) {
  if (!branch) return null;
  try {
    // Best effort inside a test run: no wait on a rate limit.
    const out = ghText(['pr', 'list', '--head', branch, '--state', 'all', '--json', 'number', '--limit', '1', '-q', '.[0].number'], undefined, { timeout: 15_000, waits: [] });
    return out ? Number(out) : null;
  } catch {
    return null;
  }
}

/** @param {{ run?: string, exit?: number, commit?: string, verdict?: string, branch?: string, coverageBuild?: boolean, report?: string } | null} cache @param {{ pr?: number | null, recordedAt?: string }} [opts] */
export function testsEndEvent(cache, { pr = null, recordedAt } = {}) {
  const row = runRow(cache?.verdict ? cache : null, { runId: cache?.run, exitCode: cache?.exit, commit: cache?.commit });
  return eventRow({
    id: `${cache?.run}:tests_end`,
    stage: 'tests_end',
    ts: recordedAt ?? new Date(),
    pr,
    branch: cache?.branch,
    head: cache?.commit,
    detail: cache?.coverageBuild ? `coverage build: ${row.verdict}` : row.verdict,
    link: cache?.report,
    source: 'cloud-test',
    recordedAt,
  });
}

// Hashed: BigQuery caps an insertId at 128 characters; the same row must give the same id.
export const staticInsertId = (row) => createHash('sha256').update([row.run_id, row.tool, row.kind, row.rule, row.source].join('\n')).digest('hex');

function readStaticVerdict(report) {
  try {
    return readJson(path.join(report, 'static-verdict.json'));
  } catch {
    return null;
  }
}

/** None, or one that cannot be read, is a full run's. @param {string} file */
export function readSelection(file) {
  try {
    const selection = readJson(file);
    return selection && typeof selection === 'object' ? selection : null;
  } catch {
    return null;
  }
}

/** The files of the JUnit reports the run kept, the suite's and each lane's under its name (#459). @param {string} report @param {Record<string, any>} summary */
function junitFiles(report, summary) {
  const read = (/** @type {string} */ name, /** @type {unknown} */ value, suite = null) => {
    const profile = profileOf(value);
    return profile ? readJunit(path.join(report, 'junit', name), profile, { suite }).files : [];
  };
  return [...(summary.suite?.ran ? read('suite', summary.suite.report) : []), ...(summary.productLanes ?? []).flatMap((l) => read(`lane-${l.name}`, l.junit?.report, l.name))];
}

/** One set of rows for the direct write and the result file alike (#1995). */
export function rowsFor({ report, run, cache, pr = null, recordedAt, reportUploaded, source = 'build', selection }, { measured = () => measuredSources(ROOT), version = rtVersion() } = {}) {
  const ofCar = (table, rows) => (writesCarIssue(version) ? withCarIssue(table, rows) : rows);
  if (cache) {
    const data = readJson(cache);
    return { runs: ofCar('test_runs', [wrapperRow(data, { pr, recordedAt })]), files: [], coverage: [], findings: [], events: data?.run ? ofCar('car_events', [testsEndEvent(data, { pr, recordedAt })]) : [] };
  }
  const summary = readJson(path.join(report, 'summary.json'));
  const runId = run || summary.run;
  const vitestFile = path.join(report, 'vitest.json');
  const vitest = fs.existsSync(vitestFile) ? readJson(vitestFile) : null;
  return {
    runs: ofCar('test_runs', [runRow(summary, { runId, source, recordedAt, reportUploaded, selection: readSelection(selection ?? path.join(report, 'test-selection.json')) })]),
    files: [...fileRows(vitest, { runId, commit: summary.commit }, { source, recordedAt }), ...junitRows(junitFiles(report, summary), { runId, commit: summary.commit }, { source, recordedAt })],
    coverage: coverageRows(readCoverage(report, { measured }), { runId, commit: summary.commit }, { source, recordedAt }),
    findings: staticRows(readStaticVerdict(report), { runId, commit: summary.commit, branch: summary.branch }, { source, recordedAt }),
  };
}

// A new test_runs column must join a group here: a table not yet set up refuses the whole row ("no such field"),
// and the retry drops only the groups the refusal names (all of them when it names none).
export const LATE_GROUPS = Object.freeze([
  Object.freeze(['type_checked_pct', 'type_checked_files', 'type_checked_total']),
  Object.freeze(['provision_seconds']),
  GATE_COLUMNS,
  CHANGED_COVERAGE_COLUMNS,
  SURVEY_COLUMNS,
  SCOPE_COLUMNS,
  CPU_COLUMNS,
  RETRIED_COLUMNS,
]);
export const LATE_COLUMNS = Object.freeze(LATE_GROUPS.flat());

const noSuchField = (error) => /no such field/i.test(String(error?.message ?? error));
// A REPEATED column takes no null: failed_gates with none known goes unnamed, which BigQuery stores as [].
const without = (runs, columns) => runs.map((row) => Object.fromEntries(Object.entries(row).filter(([name, value]) => !columns.includes(name) && !(name === 'failed_gates' && value == null))));
const behind = (columns) => `test_runs has no ${columns.join(', ')} yet (bash rational-trains/quality/setup.sh --tables adds ${columns.length > 1 ? 'them' : 'it'}): the run row went without ${columns.length > 1 ? 'them' : 'it'}`;

export function lateColumnsNamed(message) {
  const text = String(message ?? '');
  const named = LATE_GROUPS.filter((group) => group.some((column) => text.includes(column))).flat();
  return named.length ? named : [...LATE_COLUMNS];
}

export async function appendRuns(runs, opts) {
  try {
    return { n: await append('test_runs', without(runs, []), opts) };
  } catch (error) {
    if (!noSuchField(error)) throw error;
    const first = lateColumnsNamed(error?.message ?? error);
    try {
      return { n: await append('test_runs', without(runs, first), opts), schemaBehind: behind(first) };
    } catch (again) {
      if (first.length === LATE_COLUMNS.length || !noSuchField(again)) throw again;
      return { n: await append('test_runs', without(runs, LATE_COLUMNS), opts), schemaBehind: behind([...LATE_COLUMNS]) };
    }
  }
}

/** Every table rowsFor() fills, so the station's shadow fingerprint covers all the direct insert sends. @param {ReturnType<typeof rowsFor>} rows */
export function testRunEnvelope({ runs, files, coverage, findings, events }, { repo = config().repo, now = new Date(), provenance = ownProvenance({ withContext: true }), version = rtVersion() } = {}) {
  const tables = { test_runs: runs, test_files: files, coverage_dirs: coverage, static_findings: findings, car_events: events };
  return envelope({
    kind: 'test-run',
    repo,
    subject: { run_id: runs[0]?.run_id, source: runs[0]?.source },
    rows: Object.fromEntries(Object.entries(tables).filter(([, list]) => list?.length)),
    producer: 'write-test-run.mjs',
    version,
    now,
    provenance,
  });
}

const failure = (error) => ({ ok: false, error: String(error?.message ?? error).slice(0, 300) });

async function putRows(rows, spec, { auth, fetchImpl, env, version }) {
  try {
    return await putResult(testRunEnvelope(rows, { version }), { env: { ...env, RT_INBOX: spec }, token: () => auth, fetchImpl, warn: () => {} });
  } catch (error) {
    return failure(error);
  }
}

// Throws on a refusal of the run's rows; the static rows and the ride's event only warn.
async function insertRows({ runs, files, coverage, findings, events }, { auth, fetchImpl, pr }) {
  const { n, schemaBehind } = await appendRuns(runs, { token: auth, fetchImpl, idOf: (row) => `${row.run_id}:${row.source}` });
  const m = files.length ? await append('test_files', files, { token: auth, fetchImpl }) : 0;
  const c = coverage.length ? await append('coverage_dirs', coverage, { token: auth, fetchImpl, idOf: (row) => `${row.run_id}:${row.dir}:${row.source}` }) : 0;
  let s = 0;
  let staticError = null;
  if (findings.length) {
    try {
      s = await append('static_findings', findings, { token: auth, fetchImpl, idOf: staticInsertId });
    } catch (error) {
      staticError = String(error?.message ?? error).slice(0, 300);
    }
  }
  if (events?.length) {
    await record({ car_events: events }, { token: auth, fetchImpl });
    refreshTrainStatus(pr);
  }
  return { ok: true, runs: n, files: m, coverage: c, static: s, ...(staticError ? { staticError } : {}), ...(schemaBehind ? { schemaBehind } : {}), runId: runs[0].run_id };
}

// Never throws; the inbox put and the insert never change each other's outcome.
/**
 * @param {{ report?: string, run?: string, cache?: string, pr?: number | null, recordedAt?: string, reportUploaded?: boolean, selection?: string, source?: string, inbox?: string }} options
 * @param {{ token?: string, fetchImpl?: typeof fetch, env?: NodeJS.ProcessEnv, version?: string | null }} [opts] version: the rows' producer's
 * @returns {Promise<{ ok: boolean, error?: string, runId?: string, runs?: number, files?: number, coverage?: number, static?: number, staticError?: string, schemaBehind?: string, inbox?: { ok: boolean, name?: string, existed?: boolean, where?: string, error?: string } | null }>}
 */
export async function writeTestRun(options, { token, fetchImpl = fetch, env = process.env, version = rtVersion() } = {}) {
  let rows;
  let auth;
  try {
    rows = rowsFor(options, { version });
    auth = token ?? (options.cache || !env.BUILD_ID ? gcloudToken() : await metadataToken(fetchImpl));
  } catch (error) {
    return failure(error);
  }
  const [inserted, put] = await Promise.all([insertRows(rows, { auth, fetchImpl, pr: options.pr }).catch(failure), options.inbox ? putRows(rows, options.inbox, { auth, fetchImpl, env, version }) : null]);
  return put ? { ...inserted, inbox: put } : inserted;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i].replace(/^--/, '');
    out[key] = argv[i + 1];
    i += 1;
  }
  return out;
}

if (isMain(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  let pr = null;
  if (args.cache) {
    try {
      pr = prOf(readJson(args.cache).branch);
    } catch {
      // The write below says what is wrong with the cache.
    }
  }
  // Only a "0" says the upload failed: an older run-tests.sh passes nothing, and its row keeps the link as before.
  const reportUploaded = args.uploaded === '0' ? false : undefined;
  writeTestRun({ report: args.report, run: args.run, cache: args.cache, pr, inbox: args.inbox, reportUploaded, selection: args.selection }).then((result) => {
    if (result.ok) say(`${result.runId}: ${result.runs} run row, ${result.files} file rows, ${result.coverage} coverage rows, ${result.static} static-analysis rows written`);
    else say(`not written (${result.error}); the run's verdict is unaffected`);
    if (result.staticError) say(`the static-analysis rows were not written (${result.staticError}); the run's verdict is unaffected`);
    if (result.schemaBehind) say(result.schemaBehind);
    if (result.inbox?.ok) say(`result file ${result.inbox.name} ${result.inbox.existed ? 'was already' : 'put'} in ${result.inbox.where}`);
    else if (result.inbox) say(`result file not put in the inbox (${result.inbox.error}); the rows and the run's verdict are unaffected`);
    process.exitCode = 0;
  });
}
