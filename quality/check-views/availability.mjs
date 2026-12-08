// The outage from 23:50 on Sunday 11-01 is restored at 00:10, Monday: in the ISO week after the one it started in. A
// gap over 900 s cuts an outage.
import { body, FIRST_REPO, rowsOf, wall } from './fixture.mjs';
import { SECOND_REPO } from './repo.mjs';

const TYPES = { recorded_at: 'TIMESTAMP', target: 'STRING', ok: 'BOOL', status: 'INT64', latency_ms: 'INT64', reason: 'STRING' };
const run = (at, target, ok, status, latency_ms, reason = null, repo = undefined) => ({ recorded_at: wall(`2026-${at}`), target, ok, status, latency_ms, reason, ...(repo ? { repo } : {}) });
const failed = (status) => `${status} (expected 200)`;
export const AVAILABILITY_PROBES = [
  run('11-01T11:00', 'app', true, 200, 100),
  run('11-01T11:05', 'app', false, 500, 300, failed(500)),
  run('11-01T11:07', 'app', false, 500, 250, failed(500), SECOND_REPO),
  run('11-01T11:10', 'app', true, 200, 200),
  run('11-01T23:50', 'app', false, null, 10000, 'no answer within 10 s'),
  run('11-01T23:52', 'app', true, 200, 150, null, SECOND_REPO),
  run('11-01T23:55', 'app', false, 503, 400, failed(503)),
  run('11-02T00:05', 'app', false, 503, 500, failed(503)),
  run('11-02T00:10', 'app', true, 200, 300),
  run('11-04T10:00', 'app', false, 502, 600, failed(502)),
  run('11-04T10:05', 'app', false, 502, 700, failed(502)),
  run('11-04T10:10', 'app', true, 200, 100),
  run('11-16T11:00', 'app', true, 200, 100),
  run('11-02T11:00', 'site', true, 200, 50),
  run('11-02T11:05', 'site', false, 404, 60, failed(404)),
  run('11-02T11:10', 'site', false, 404, 70, failed(404)),
  run('11-05T11:00', 'api', true, 200, 100),
  run('11-05T11:05', 'api', false, 503, 200, failed(503)),
  run('11-05T11:10', 'api', false, 503, 300, failed(503)),
  run('11-05T13:00', 'api', true, 200, 400),
  run('11-05T13:05', 'api', false, 503, 500, failed(503)),
  run('11-05T14:00', 'api', false, 503, 600, failed(503)),
  run('11-05T14:05', 'api', false, 503, 700, failed(503)),
  run('11-05T14:10', 'api', true, 200, 800),
  run('11-06T11:00', 'web', false, 503, 100, failed(503)),
  { ...run('11-06T11:15', 'web', false, 503, 200, failed(503)), recorded_at: wall('2026-11-06T11:15:00.500') },
  run('11-06T11:20', 'web', true, 200, 300),
  run('11-06T12:00', 'web', false, 503, 400, failed(503)),
  run('11-06T12:15', 'web', false, 503, 500, failed(503)),
  run('11-06T12:20', 'web', true, 200, 600),
];
const MINE = ['probe_runs_latest', 'v_incidents'];
const swap = (text) => body(text).replace(/`\{\{project\}\}\.\{\{dataset\}\}\.([A-Za-z0-9_]+)`/g, (whole, name) => (MINE.includes(name) ? `ax_${name}` : whole));
export const AVAILABILITY_COLUMNS = {
  v_incidents: ['side target started_at restored_at duration_min failed_runs reason', 'target, started_at'],
  v_availability: ['side target grain period runs ok_runs availability_pct p50_latency_ms p95_latency_ms outages_restored mttr_min', 'target, grain, period'],
};
const column = (c) => (/_at$/.test(c) ? `FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', ${c}) AS ${c}` : c === 'period' ? 'CAST(period AS STRING) AS period' : c === 'side' ? `IF(repo = '${FIRST_REPO}', 'first', repo) AS side` : c);

/** @param {Record<string, string>} sql  view name -> file text */
export function availabilitySql(sql, view) {
  const [columns, order] = AVAILABILITY_COLUMNS[view];
  const ctes = [`ax_probe_runs_latest AS (${rowsOf(AVAILABILITY_PROBES, TYPES)})`, `ax_v_incidents AS (\n${swap(sql.v_incidents)}\n)`];
  return `WITH ${ctes.join(',\n')}\nSELECT ${columns.split(' ').map(column).join(', ')} FROM (${swap(sql[view])}) ORDER BY side != 'first', ${order}`;
}
export const availabilityRow = (r, view) =>
  AVAILABILITY_COLUMNS[view][0].split(' ').map((k) => {
    const v = r[k];
    if (v == null) return null;
    return /^-?[\d.]+(e-?\d+)?$/.test(String(v)) && k !== 'period' ? Math.round(Number(v) * 1e4) / 1e4 : String(v);
  });
const N = null;
const T = (at) => wall(`2026-${at}`);
const empty = (target, from, to) => Array.from({ length: to - from + 1 }, (_, i) => ['first', target, 'day', `2026-11-${String(from + i).padStart(2, '0')}`, 0, 0, N, N, N, N, N]);
export const AVAILABILITY_WANT = {
  v_incidents: [
    ['first', 'api', T('11-05T11:05'), N, N, 2, failed(503)],
    ['first', 'api', T('11-05T14:00'), T('11-05T14:10'), 10, 2, failed(503)],
    ['first', 'app', T('11-01T23:50'), T('11-02T00:10'), 20, 3, 'no answer within 10 s'],
    ['first', 'app', T('11-04T10:00'), T('11-04T10:10'), 10, 2, failed(502)],
    ['first', 'site', T('11-02T11:05'), N, N, 2, failed(404)],
    ['first', 'web', T('11-06T12:00'), T('11-06T12:20'), 20, 2, failed(503)],
  ],
  // The latencies leave out 22:50's timeout: 11-01's are 100, 300, 200 and 400 (p50 250, p95 385).
  v_availability: [
    ['first', 'api', 'day', '2026-11-05', 8, 3, 37.5, 450, 765, 1, 10],
    ['first', 'api', 'week', '2026-11-02', 8, 3, 37.5, 450, 765, 1, 10],
    ['first', 'app', 'day', '2026-11-01', 5, 2, 40, 250, 385, 0, N],
    ['first', 'app', 'day', '2026-11-02', 2, 1, 50, 400, 490, 1, 20],
    ...empty('app', 3, 3),
    ['first', 'app', 'day', '2026-11-04', 3, 1, 33.3333, 600, 690, 1, 10],
    ...empty('app', 5, 15),
    ['first', 'app', 'day', '2026-11-16', 1, 1, 100, 100, 100, 0, N],
    ['first', 'app', 'week', '2026-10-26', 5, 2, 40, 250, 385, 0, N],
    ['first', 'app', 'week', '2026-11-02', 5, 2, 40, 500, 680, 2, 15],
    ['first', 'app', 'week', '2026-11-09', 0, 0, N, N, N, N, N],
    ['first', 'app', 'week', '2026-11-16', 1, 1, 100, 100, 100, 0, N],
    ['first', 'site', 'day', '2026-11-02', 3, 1, 33.3333, 60, 69, 0, N],
    ['first', 'site', 'week', '2026-11-02', 3, 1, 33.3333, 60, 69, 0, N],
    ['first', 'web', 'day', '2026-11-06', 6, 2, 33.3333, 350, 575, 1, 20],
    ['first', 'web', 'week', '2026-11-02', 6, 2, 33.3333, 350, 575, 1, 20],
    [SECOND_REPO, 'app', 'day', '2026-11-01', 2, 1, 50, 200, 245, 0, N],
    [SECOND_REPO, 'app', 'week', '2026-10-26', 2, 1, 50, 200, 245, 0, N],
  ],
};
