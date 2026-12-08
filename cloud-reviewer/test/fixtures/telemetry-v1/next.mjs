import fs from 'node:fs';

export const V1_CAR = JSON.parse(fs.readFileSync(new URL('car-0.7.15.json', import.meta.url), 'utf8'));
export const V1_REGISTER = JSON.parse(fs.readFileSync(new URL('register-0.7.15.json', import.meta.url), 'utf8'));

/** @type {{ name: string, type: string, mode: string }[]} the next version's columns, as deploy.sh adds them to telemetry_cars */
export const NEXT_COLUMNS = [
  { name: 'car_queue_seconds', type: 'INTEGER', mode: 'NULLABLE' },
  { name: 'tests_verdicts_SKIPPED', type: 'INTEGER', mode: 'NULLABLE' },
];

/** @param {Record<string, any>} car an older envelope @param {Record<string, any>} fields FIELDS under `underNext` @returns {Record<string, any>} the same car as the next version sends it */
export const asNext = (car, fields) => ({
  ...car,
  v: fields.v,
  car: { ...car.car, queue_seconds: 40, developer_effort: 'turbo' },
  tests: { ...car.tests, verdicts: { ...car.tests.verdicts, SKIPPED: 1 } },
  errors: car.errors ?? Object.fromEntries([...fields.lists.error_code, 'other'].map((k) => [k, 0])),
});

/**
 * The version after fields.json's, known only to tests: one new nullable field, one new value of a scalar list, one new counts key; put back after `fn`.
 * @template T @param {Record<string, any>} fields  telemetry.mjs's FIELDS @param {() => Promise<T>} fn @returns {Promise<T>}
 */
export async function underNext(fields, fn) {
  const saved = structuredClone(fields);
  const v = fields.v + 1;
  fields.v = v;
  fields.supported = [...fields.supported, v];
  fields.fields.car.fields.queue_seconds = { type: 'integer', min: 0, max: 100000000, null: true, since: v };
  fields.lists.effort = [...fields.lists.effort, 'turbo'];
  fields.lists.test_verdict = [...fields.lists.test_verdict, 'SKIPPED'];
  fields.values_since = { ...fields.values_since, effort: { turbo: v }, test_verdict: { SKIPPED: v } };
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(fields)) delete fields[key];
    Object.assign(fields, saved);
  }
}
