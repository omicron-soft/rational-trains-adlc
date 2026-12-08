// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { readNotifications } from '../../train/status/mcp-server.mjs';

const AT = Date.parse('2026-11-18T12:00:00.000Z');
const minAgo = (/** @type {number} */ min) => new Date(AT - min * 60_000).toISOString();
const notice = (/** @type {string} */ id, /** @type {number} */ min, more = {}) => ({ notification_id: id, recorded_at: minAgo(min), source: 'dispatch', kind: 'report', severity: 'action', train_issue: 900, text: `#900 ${id}`, pushed: null, push_error: null, repo: REPO, ...more });
const NOTICES = [
  notice('dispatch:report:900:a', 30, { pushed: false, push_error: 'not pushed yet' }),
  notice('dispatch:report:900:a', 29, { pushed: true }),
  notice('health-told:health:-:b', 20, { source: 'health-told', kind: 'health', train_issue: null, text: '🔴 health: the journal cannot be read' }),
  notice('dispatch:stall:901:c', 300, { kind: 'stall', severity: 'warn', train_issue: 901, pushed: false, push_error: 'exit 1' }),
  notice('dispatch:report:900:z', 1, { repo: 'someone/else' }),
];
const ids = (/** @type {any[]} */ rows) => rows.map((r) => [r.notification_id, r.pushed]);
/** BigQuery's REST answer: every value a string, a moment its epoch seconds. @param {unknown} v */
const restOf = (v) => (v == null ? null : typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? String(Date.parse(v) / 1000) : String(v));

// protects: a notice's older row served as its state, another deployment's notices shown, or a store's shape ('true', epoch seconds) passed on raw (#1273)
test("#1273 notifications read notifications_latest on the SQLite twin and from BigQuery's REST shape alike: a notice's newest row, newest first, by train and since", async () => {
  const fx = fixtureJournal({ rows: { notifications: NOTICES } });
  const ask = async (/** @type {string} */ view, /** @type {string} */ sql) => ({ journal: { read: view }, rows: fx.query(sql) });
  const all = await readNotifications(ask, { train: null, since: null });
  assert.deepEqual(ids(all.rows), [['health-told:health:-:b', null], ['dispatch:report:900:a', true], ['dispatch:stall:901:c', false]], "the delivered row is the notice's state; another repository's is not read");
  assert.deepEqual([all.rows[1].recorded_at, all.rows[2].push_error, all.rows[2].train_issue, all.rows[2].severity], [minAgo(29), 'exit 1', 901, 'warn']);
  assert.deepEqual(ids((await readNotifications(ask, { train: 900, since: null })).rows), [['dispatch:report:900:a', true]]);
  assert.deepEqual(ids((await readNotifications(ask, { train: null, since: minAgo(29) })).rows), [['health-told:health:-:b', null], ['dispatch:report:900:a', true]], 'since is at or after');

  /** @type {string[]} */
  const sent = [];
  const rest = await readNotifications(async (view, sql) => (sent.push(sql), { journal: { read: view }, rows: fx.query(sql).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, restOf(v)]))) }), { train: null, since: null });
  assert.deepEqual(rest.rows, all.rows, "BigQuery's REST shape reads as the twin's");
  const schema = fs.readFileSync(path.join(systemRoot(), 'quality', 'schema', 'notifications.json'), 'utf8');
  for (const column of /^SELECT (.*?) FROM/.exec(sent[0])?.[1].split(', ') ?? []) assert.ok(schema.includes(`"name": "${column}"`), `notifications has ${column}`);
  assert.match(sent[0], /FROM `\{\{project\}\}\.\{\{dataset\}\}\.notifications_latest` AS v WHERE \(v\.repo = '\{\{repo\}\}'.* ORDER BY v\.recorded_at DESC, v\.notification_id LIMIT 100$/);
  fx.close();
});
