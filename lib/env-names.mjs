// No import: the session hook's copy carries this file beside settings.mjs (session-hook-install.mjs COPIED).
// No @ts-check: a product's type check of ci/flag-context.mjs reads it (ci/public-paths.mjs).

/** The system's environment switches, each `RT_<name>` (#608). */
export const SWITCHES = Object.freeze(/** @type {const} */ (['QUALITY_OFF', 'LEDGER_OFF', 'LEASES_OFF', 'TEST_REAL_HOME', 'TEST_WORKERS', 'TRAIN', 'FLAG_BASE', 'SEMGREP_RULES', 'NOTIFY_ENV']));
/** #608: the switches' prefix before RT_, read for one release; #496 retires it. */
export const OLD_SWITCH_PREFIX = 'RATIO_';

/** @typedef {typeof SWITCHES[number]} Switch */

/** @param {Switch} name */
export const switchName = (name) => `RT_${name}`;
/** @param {Switch} name */
export const oldSwitchName = (name) => `${OLD_SWITCH_PREFIX}${name}`;

/**
 * `RT_<name>` when it is set (empty too), else `RATIO_<name>`.
 * @param {Switch} name @param {Record<string, string | undefined>} [env] @returns {string | undefined}
 */
export function readSwitch(name, env = process.env) {
  const now = env[switchName(name)];
  return now !== undefined ? now : env[oldSwitchName(name)];
}
