// @ts-check
// The CI-policy port (#2193): what a change to a CI host's own configuration risks, in words no host owns, so the
// tripwire decides on them without reading a host's syntax. An adapter owns its host's paths and compares two texts.

/** @typedef {'permissions' | 'job' | 'step' | 'check'} RiskKind */
/** @typedef {{ kind: RiskKind, path: string, detail: string }} Risk */
/** @typedef {{ path: string, before: string | null, after: string | null }} Change  null: the file is not on that side */
/** @typedef {{ host: string, owns: (file: string) => boolean, risks: (change: Change) => Risk[] }} CiPolicy */

/** @type {Readonly<Record<RiskKind, string>>} */
const WORDS = Object.freeze({ permissions: 'widens its permissions', job: 'removes a job', step: 'removes a step', check: 'weakens a check' });

/**
 * The risks of the changed files the adapter owns, each read on both sides.
 * @param {{ policy: CiPolicy, files: string[], read: (side: 'base' | 'head', file: string) => string | null }} o @returns {Risk[]}
 */
export const ciRisks = ({ policy, files, read }) => files.filter((f) => policy.owns(f)).flatMap((path) => policy.risks({ path, before: read('base', path), after: read('head', path) }));

/** @param {Risk} risk */
export const riskText = (risk) => `${risk.path} ${WORDS[risk.kind]} (${risk.detail})`;
