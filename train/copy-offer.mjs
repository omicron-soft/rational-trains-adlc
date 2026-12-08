#!/usr/bin/env node
// @ts-check
//   node rational-trains/train/copy-offer.mjs [--root DIR]
// Prints the copy refresh proposed for the next train when the system has a newer release than the product's copy.
// 0 read (a proposal or none), 1 not read, 2 usage.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { changesBetween, compareVersions, FLOOR, Refused, TAG, versionAt } from '../ci/copy-refresh.mjs';
import { COPY_FILE, parseRecord, SYSTEM_DIR } from '../ci/copy-integrity.mjs';
import { repoCodes, systemRepo as systemRepoSetting } from '../lib/product.mjs';
import { config as deployment } from '../lib/config.mjs';
import { productRoot } from '../lib/system-root.mjs';
import { ghText } from '../quality/gh.mjs';
import { CHECK_EVERY_MS, readObject as readState } from './watch/release-check.mjs';

export { CHECK_EVERY_MS };
const UPDATE = 'train/update.mjs';
export const COPY_VERSION = `${SYSTEM_DIR}/VERSION`;

/** @typedef {(args: string[]) => string} Gh */
/** @typedef {{ state: 'absent' } | { state: 'unsourced' } | { state: 'current', version: string } | { state: 'behind', product: string, before: string, version: string, changes: number | null, breaking: number | null, source?: string, update?: true }} Offer */
/** @typedef {{ state: 'copy', version: string, source: string, commit: string } | { state: 'before-releases', source: string, commit: string }} Copy */

/** A record with no x.y.z rational-trains/VERSION is a copy from before the system's own releases: rt#178 @param {string} root @returns {Copy | null} */
export function copyOf(root) {
  const file = path.join(root, COPY_FILE);
  if (!fs.existsSync(file)) return null;
  const { source, commit } = parseRecord(fs.readFileSync(file, 'utf8'));
  const version = versionAt(path.join(root, COPY_VERSION));
  return version ? { state: 'copy', version, source, commit } : { state: 'before-releases', source, commit };
}

/**
 * The repository whose v<x.y.z> tags are the releases; never an era record's source, whose tags are not the system's: rt#178
 * @param {{ copy: Copy, given?: string | null, systemRepo?: () => string | null }} o @returns {string}
 */
export function releaseSource({ copy, given, systemRepo = systemRepoSetting }) {
  if (given) return given;
  if (copy.state === 'copy') return copy.source;
  const own = systemRepo();
  if (own) return own;
  throw new Refused(`this copy was recorded from ${copy.source} before the system had its own releases: give --source <owner/repo>, or RT_SYSTEM_REPO in rational-trains.product.conf`);
}

/** @param {Gh} gh @param {string} source @param {string} version @returns {string} */
export const changelogAt = (gh, source, version) => gh(['api', '-H', 'Accept: application/vnd.github.raw', `repos/${source}/contents/CHANGELOG.md?ref=v${version}`]);

/** The source's release versions, oldest first. @param {Gh} gh @param {string} source @returns {string[]} */
export function releasesOf(gh, source) {
  const refs = gh(['api', '--paginate', `repos/${source}/git/matching-refs/tags/v`, '--jq', '.[].ref']);
  return refs.split('\n').flatMap((ref) => TAG.exec(ref.trim().replace(/^refs\/tags\//, ''))?.[1] ?? []).sort(compareVersions);
}

/** @param {Gh} gh @param {string} source @returns {string | null} */
export const latestRelease = (gh, source) => releasesOf(gh, source).at(-1) ?? null;

/** @param {{ root: string, gh: Gh, product: () => string, systemRepo?: () => string | null }} o @returns {Offer} */
export function offerOf({ root, gh, product, systemRepo = systemRepoSetting }) {
  const copy = copyOf(root);
  if (!copy) return { state: 'absent' };
  if (copy.state === 'before-releases' && !systemRepo()) return { state: 'unsourced' };
  const source = releaseSource({ copy, systemRepo });
  const before = copy.state === 'copy' ? copy.version : FLOOR;
  const latest = latestRelease(gh, source);
  if (!latest || compareVersions(latest, before) <= 0) return { state: 'current', version: before };
  const update = fs.existsSync(path.join(root, SYSTEM_DIR, UPDATE)) ? { update: /** @type {const} */ (true) } : {};
  return { state: 'behind', product: product(), before, version: latest, ...countsOf(gh, source, before, latest), ...(copy.state === 'copy' ? {} : { source }), ...update };
}

/** @param {Gh} gh @param {string} source @param {string} from @param {string} to @returns {{ changes: number | null, breaking: number | null }} */
function countsOf(gh, source, from, to) {
  try {
    const entries = changesBetween(changelogAt(gh, source, to), from, to);
    return { changes: entries.reduce((n, e) => n + e.breaking.length + e.rest.length, 0), breaking: entries.reduce((n, e) => n + e.breaking.length, 0) };
  } catch {
    return { changes: null, breaking: null };
  }
}

/** @param {string} version */
const onText = (version) => (version === FLOOR ? "a copy from before the system's releases" : version);

const UNSOURCED = "a copy from before the system's releases: set RT_SYSTEM_REPO=<owner/name>";

/** @param {Extract<Offer, { state: 'behind' }>} o */
export const offerText = (o) =>
  `Rational Trains ${o.version} is out; ${o.product} is on ${onText(o.before)}: ${o.changes == null ? 'its changes could not be read' : `${o.changes} change${o.changes === 1 ? '' : 's'}, ${o.breaking} breaking`}. ${o.update ? `To update: node ${SYSTEM_DIR}/${UPDATE}` : `Proposed for the next train: a copy refresh, node ${SYSTEM_DIR}/ci/copy-refresh.mjs`} --to v${o.version}${o.source ? ` --source ${o.source}` : ''}`;

/** @returns {string} the product's own repository code, else its repository's name */
function productName() {
  try {
    const own = [...repoCodes()].find(([, repo]) => repo === '.')?.[0];
    return own ? own.toUpperCase() : deployment().repoName;
  } catch {
    return 'the product';
  }
}

/**
 * The tick's step: at most one read a day, one push per version, and never a throw.
 * @param {{ root: string, gh: Gh, notify: (message: string) => boolean | null, state: string, now: Date, dry: boolean, product?: () => string }} o
 * @returns {string | null}
 */
export function offerStep({ root, gh, notify, state, now, dry, product = productName }) {
  const last = readState(state).copyOffer ?? {};
  if (now.getTime() - Date.parse(last.checkedAt) < CHECK_EVERY_MS) return null;
  let offered = last.offered ?? null;
  let line = null;
  try {
    const offer = offerOf({ root, gh, product });
    if (offer.state === 'absent') return null;
    if (offer.state === 'unsourced') line = `copy offer not read (${UNSOURCED})`;
    if (offer.state === 'behind' && !(offered && compareVersions(offer.version, offered) <= 0)) {
      if (dry) return `would propose Rational Trains ${offer.version} (the copy is on ${onText(offer.before)}): one push`;
      const sent = notify(offerText(offer));
      if (sent === null) {
        offered = offer.version;
        line = `copy offer of ${offer.version} not pushed: push is turned off`;
      } else if (sent) {
        offered = offer.version;
        line = `PROPOSED Rational Trains ${offer.version} to ${offer.product} (on ${onText(offer.before)}): one push`;
      } else line = `copy offer of ${offer.version} reached no push channel; tomorrow's read tries again`;
    }
  } catch (error) {
    line = `copy offer not read (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)})`;
  }
  if (dry) return line;
  try {
    fs.mkdirSync(path.dirname(state), { recursive: true });
    fs.writeFileSync(state, JSON.stringify({ ...readState(state), copyOffer: { checkedAt: now.toISOString(), offered } }));
  } catch {
    // Unremembered: read again at the next tick, noisy and never silent.
  }
  return line;
}

if (isMain(import.meta.url)) {
  /** @type {{ root?: string }} */
  let a;
  try {
    ({ values: a } = parseArgs({ options: { root: { type: 'string' } } }));
  } catch {
    console.error('node rational-trains/train/copy-offer.mjs [--root DIR]');
    process.exit(2);
  }
  try {
    const offer = offerOf({ root: a.root ? path.resolve(a.root) : productRoot(), gh: (args) => ghText(args), product: productName });
    if (offer.state === 'absent') console.log(`copy offer: none (no ${COPY_FILE}: the system is not a copy here)`);
    else if (offer.state === 'unsourced') console.log(`copy offer: not read (${UNSOURCED})`);
    else if (offer.state === 'current') console.log(`copy offer: none (the copy is on ${offer.version}, the system's latest release)`);
    else console.log(`copy offer: ${offerText(offer)}`);
  } catch (error) {
    console.log(`copy offer: not read (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0]})`);
    process.exit(1);
  }
}
