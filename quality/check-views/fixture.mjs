import { timeZone } from '../../lib/config.mjs';

// Swaps work on the unrendered `{{project}}.{{dataset}}.<name>` text; query() and dryRun() fill it in.
export const Q = '{{project}}.{{dataset}}';

// #1986: the fixtures' times are wall clock in the deployment's zone, so a row's day is the one written in any zone.
/** @param {Record<string, string>} views @param {string} [zone] */
export const pinZone = (views, zone = timeZone()) => Object.fromEntries(Object.entries(views).map(([name, text]) => [name, text.replaceAll('{{time_zone}}', zone)]));

/** @param {string} zone @param {number} ms  the wall clock at `ms` in `zone`, read as UTC, less `ms` */
const offsetMs = (zone, ms) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(ms).map(({ type, value }) => [type, value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - Math.floor(ms / 1000) * 1000;
};
/** The UTC instant, as `YYYY-MM-DDTHH:MM:SS[.fff]Z`, whose wall clock in `zone` is `local` (`YYYY-MM-DDTHH:MM[:SS[.fff]]`). @param {string} local @param {string} [zone] */
export const wall = (local, zone = timeZone()) => {
  const asUtc = Date.parse(`${local.length === 16 ? `${local}:00` : local}Z`);
  const ms = asUtc - offsetMs(zone, asUtc - offsetMs(zone, asUtc));
  return new Date(ms).toISOString().replace('.000Z', 'Z');
};

export const body = (sql) => String(sql).replace(/^[\s\S]*?CREATE OR REPLACE VIEW `[^`]+` AS\s*/, '');

export const viewName = (sql) => String(sql).match(/CREATE OR REPLACE VIEW `\{\{project\}\}\.\{\{dataset\}\}\.([A-Za-z0-9_]+)`/)?.[1] ?? null;

const quoted = (v) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const literal = (type, v) => {
  if (v == null) return `CAST(NULL AS ${type})`;
  if (type === 'STRING') return quoted(v);
  if (type === 'TIMESTAMP' || type === 'DATE' || type === 'NUMERIC') return `${type} '${v}'`;
  if (type === 'BOOL') return v ? 'TRUE' : 'FALSE';
  if (type === 'ARRAY<STRING>') return v.length ? `[${v.map(quoted).join(', ')}]` : 'ARRAY<STRING>[]';
  return String(Number(v));
};
// A fixture row that names no repo is the first deployment's, which the views write as `{{repo}}`.
export const FIRST_REPO = '{{repo}}';
const withRepo = (types) => ('repo' in types ? types : { ...types, repo: 'STRING' });
const cell = (r, k, t) => (k === 'repo' && r.repo === undefined ? quoted(FIRST_REPO) : literal(t, r[k]));
export const structs = (rows, types) => rows.map((r) => `STRUCT(${Object.entries(withRepo(types)).map(([k, t]) => `${cell(r, k, t)} AS \`${k}\``).join(', ')})`).join(',\n    ');

export const none = (types) => `SELECT ${Object.entries(withRepo(types)).map(([k, t]) => `CAST(NULL AS ${t}) AS \`${k}\``).join(', ')} LIMIT 0`;
export const rowsOf = (rows, types) => (rows?.length ? `SELECT * FROM UNNEST([\n    ${structs(rows, types)}\n  ])` : none(types));

/** @param {boolean} keyed  the deployed view has the repo column */
export const trainKey = (keyed) => (keyed ? "CONCAT(repo, '#', CAST(train_issue AS STRING))" : 'train_issue');

export const stamp = (column) => `FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', ${column}) AS ${column}`;
