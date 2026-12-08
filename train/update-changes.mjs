#!/usr/bin/env node
// @ts-check
//   node rational-trains/train/update-changes.mjs [--to v<version>] [--source <owner/repo>] [--all] [--root DIR]
// Prints where a product's copy of the system stands (at the system's own root, this machine's deployment of it): installed,
// latest, target and every change between, breaking first.
// 0 read, 1 not read (gh or the network), 2 usage or refused. It writes nothing.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { changesBetween, compareVersions, FIRST_ARTIFACT, FLOOR, Refused, SOURCE, TAG } from '../ci/copy-refresh.mjs';
import { COPY_FILE } from '../ci/copy-integrity.mjs';
import { systemFolderOf } from '../ci/system-smoke.mjs';
import { deploymentOf, dispatcherWorktree } from '../lib/files.mjs';
import { ownVersion, parseRemote, primaryCheckout, PRODUCT_FILE } from '../lib/settings.mjs';
import { productRoot } from '../lib/system-root.mjs';
import { ledgerFile, movedSource, readLedger, sourceMoves } from '../lib/update-migrations.mjs';
import { ghText } from '../quality/gh.mjs';
import { changelogAt, copyOf, releasesOf, releaseSource } from './copy-offer.mjs';

export { releaseSource };

const USAGE = 'node rational-trains/train/update-changes.mjs [--to v<version>] [--source <owner/repo>] [--all] [--root DIR]';
export const MARKDOWN_CAP = 60_000;
/** #953: the bridge, the oldest release a rollback goes back to, whose controller prepares a candidate and reads the newer settings. */
export const ROLLBACK_FLOOR = '0.7.24';

/** @typedef {import('./copy-offer.mjs').Copy} Copy */
/** @typedef {import('./copy-offer.mjs').Gh} Gh */
/** @typedef {{ version: string, line: string }} Change */
/** @typedef {{ releases: string[], breaking: Change[], rest: Change[] }} Changes */
/** @typedef {{ state: 'own', version: string | null, read: string }} Own the system's own checkout: the release this machine runs of it, and where that was read */
/** @typedef {{ copy: Copy | Own, source: string, from: string, to: string, latest: string | null, current: boolean, down: boolean, changes: Changes, releases: string[] }} Stand  down: a rollback (#953); releases: the source's, oldest first */

/** The system at the root, in no product's folder: the factory's own checkout, or a fixture of it (#949). @param {string} root */
export const ownRepository = (root) => systemFolderOf(root) === '' && ![COPY_FILE, PRODUCT_FILE].some((f) => fs.existsSync(path.join(path.dirname(path.resolve(root)), f)));

/** @param {string} root @returns {{ state: 'absent' } | { state: 'own' } | Copy} */
export function installedCopy(root) {
  if (ownRepository(root)) return { state: 'own' };
  return copyOf(root) ?? { state: 'absent' };
}

/**
 * The release the activation runs here, its dispatcher's worktree's, else the one the machine step last migrated to (#949).
 * @param {{ root: string, home: string, deployment: string | null, env: NodeJS.ProcessEnv }} o @returns {Own}
 */
function ownInstalled({ root, home, deployment, env }) {
  const wt = env.DISPATCH_WORKTREE || dispatcherWorktree(env.DISPATCH_CHECKOUT || (primaryCheckout(root) ?? root), deployment);
  const running = fs.existsSync(wt) ? ownVersion(path.join(wt, systemFolderOf(wt), 'VERSION')) : null;
  if (running) return { state: 'own', version: running, read: `run by ${wt}` };
  const migrated = readLedger(ledgerFile(home, deployment)).migrated ?? null;
  return { state: 'own', version: migrated, read: migrated ? 'migrated here, no dispatcher worktree' : 'no deployment on this machine' };
}

/** As configured where an insteadOf rewrites the URL to a path, as update.mjs's productRepo reads it. @param {string} root @returns {string | null} owner/name */
function originOf(root) {
  for (const args of [['remote', 'get-url', 'origin'], ['config', '--get', 'remote.origin.url']]) {
    const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined } });
    const remote = r.status === 0 ? parseRemote(r.stdout) : null;
    if (remote) return `${remote.owner}/${remote.name}`;
  }
  return null;
}

/** @param {string} changelog @param {string} from @param {string} to @returns {Changes} */
export function cumulativeChanges(changelog, from, to) {
  const entries = changesBetween(changelog, from, to);
  /** @param {'breaking' | 'rest'} kind */
  const of = (kind) => entries.flatMap((e) => e[kind].map((line) => ({ version: e.version, line })));
  return { releases: entries.map((e) => e.version), breaking: of('breaking'), rest: of('rest') };
}

/**
 * #1969: a copy's source for a rollback below a source move, the one that move left, unless `given` names one; else it is kept.
 * @param {string} source @param {{ copy: Copy, to?: string, back: boolean, given?: string }} o
 */
function backAcross(source, { copy, to, back, given }) {
  if (given || !back || copy.state !== 'copy' || to === undefined || compareVersions(to, copy.version) >= 0) return source;
  return movedSource(source, sourceMoves(copy.version, to));
}

/**
 * At the system's own root (#949) the releases are its origin's tags, and what is installed is this machine's deployment.
 * `back`: a `to` below what is installed is a rollback (#953), else it reads as nothing to update; one below a source move goes
 * through the source the move left, unless `source` names one (#1969).
 * @param {{ root: string, gh: Gh, to?: string, back?: boolean, source?: string, systemRepo?: () => string | null, home?: string, deployment?: string | null, env?: NodeJS.ProcessEnv }} o
 * @returns {Stand}
 */
export function whereItStands({ root, gh, to, back = true, source, systemRepo, home, deployment, env = process.env }) {
  const found = installedCopy(root);
  if (found.state === 'absent') throw new Refused(`no ${COPY_FILE} under ${root}: nothing is installed to update (a first copy is copy-refresh.mjs --to v<version> --source <owner/repo>)`);
  const copy = found.state === 'own' ? ownInstalled({ root, home: home ?? (env.HOME || os.homedir()), deployment: deployment === undefined ? deploymentOf(env) : deployment, env }) : found;
  const src = copy.state === 'own' ? (source ?? originOf(root)) : backAcross(releaseSource({ copy, given: source, ...(systemRepo ? { systemRepo } : {}) }), { copy, to, back, given: source });
  if (!src) throw new Refused(`${root}'s origin names no GitHub repository, whose release tags it moves to: give --source <owner/repo>`);
  const releases = releasesOf(gh, src);
  const latest = releases.at(-1) ?? null;
  const target = to ?? latest;
  if (!target) throw new Error(`${src} has no v<x.y.z> release tag`);
  const from = copy.state === 'before-releases' ? FLOOR : (copy.version ?? FLOOR);
  const down = rollback(from, back ? to : undefined, releases);
  const behind = compareVersions(target, from) > 0;
  return { copy, source: src, from, to: target, latest, current: !down && !behind, down, changes: cumulativeChanges(behind ? changelogAt(gh, src, target) : '', from, target), releases };
}

/**
 * #953: whether `to` rolls `from` back, refused before anything changes unless back one release, to one with an artifact
 * and the bridge's controller. @param {string} from @param {string | undefined} to @param {string[]} releases oldest first
 */
function rollback(from, to, releases) {
  if (to === undefined || compareVersions(to, from) >= 0) return false;
  const previous = releases.filter((v) => compareVersions(v, from) < 0).at(-1);
  const no = `a rollback goes back one release, the one before ${from}${previous ? `, v${previous}` : ''}, and no further than v${ROLLBACK_FLOOR}; nothing was changed`;
  if (compareVersions(to, FIRST_ARTIFACT) < 0) throw new Refused(`v${to} has no artifact to lay, as no release before v${FIRST_ARTIFACT} has: ${no}`);
  if (compareVersions(to, ROLLBACK_FLOOR) < 0) throw new Refused(`v${to} is older than the bridge, v${ROLLBACK_FLOOR}, whose controller a rollback hands the machine to: ${no}`);
  if (to !== previous) throw new Refused(`v${to} is not the release before ${from}: ${no}`);
  return true;
}

/** @param {Stand} s */
const installed = (s) => (s.copy.state === 'copy' ? s.copy.version : s.copy.state === 'own' ? `${s.copy.version ?? 'nothing'} (${s.copy.read})` : `before the system's releases (recorded from ${s.copy.source})`);

/** @param {Stand} s */
const headOf = (s) => `installed ${installed(s)}; latest ${s.latest ?? 'none'}; target ${s.to} (${s.source})`;

/** @param {Stand} s */
const rollbackLine = (s) => `A rollback to ${s.to}, the release before ${s.from}: ${s.from}'s changes leave with it, the settings its migrations rewrote are put back`;

/** @param {Stand} stand @param {{ all?: boolean }} [o] @returns {string[]} */
export function standLines(stand, { all = false } = {}) {
  const { breaking, rest, releases } = stand.changes;
  if (stand.current) return [headOf(stand), `Nothing to update: ${stand.copy.state === 'own' ? 'this deployment is' : 'the copy is'} on ${stand.to} or later`];
  if (stand.down) return [headOf(stand), rollbackLine(stand)];
  const restLines = all
    ? rest.map((c) => `  ${c.version} ${c.line}`)
    : releases.flatMap((v) => {
        const n = rest.filter((c) => c.version === v).length;
        return n ? [`  ${v}: ${n} change${n === 1 ? '' : 's'}`] : [];
      });
  return [
    headOf(stand),
    'Needs your action first: breaking, oldest first',
    ...(breaking.length ? breaking.map((c) => `  ${c.version} ${c.line}`) : ['  none']),
    `The rest, oldest first (${releases.length} release${releases.length === 1 ? '' : 's'})`,
    ...(restLines.length ? restLines : ['  none']),
  ];
}

/** A bare `#N`, not `ratio#N`, `owner/repo#N` or `&#N;`. */
const BARE_REF = /(^|[^\w/#&])#(\d+)\b/g;

/** The changes as a product's CHANGELOG bullets, breaking first; each bare `#N` is the system's, so it reads `<source>#N`. @param {Changes} changes @param {string} source @returns {string[]} */
export function changelogBullets(changes, source) {
  /** @param {Change} c @param {string} kind */
  const bullet = (c, kind) => `- **${c.version}${kind}** ${c.line.replace(/^- /, '').replace(BARE_REF, `$1${source}#$2`)}`;
  return [...changes.breaking.map((c) => bullet(c, ', breaking')), ...changes.rest.map((c) => bullet(c, ''))];
}

/** @param {Stand} stand @param {number} [cap] @returns {string} */
export function changesMarkdown(stand, cap = MARKDOWN_CAP) {
  /** @param {Change} c */
  const bullet = (c) => `- **${c.version}** ${c.line.replace(/^- /, '')}`;
  const { breaking, rest } = stand.changes;
  const head = `**Installed:** ${installed(stand)} · **Latest:** ${stand.latest ?? 'none'} · **Target:** ${stand.to} (\`${stand.source}\`)`;
  if (stand.down) return `${head}\n\n${rollbackLine(stand)}.\n`;
  const lines = [
    head,
    '',
    '### Needs your action first: breaking, oldest first',
    '',
    ...(breaking.length ? breaking.map(bullet) : ['None.']),
    '',
    '### The rest, oldest first',
    '',
    ...(rest.length ? rest.map(bullet) : ['None.']),
  ];
  let out = '';
  for (const [i, line] of lines.entries()) {
    const more = lines.slice(i).filter((l) => l.startsWith('- ')).length;
    if (out.length + line.length + 1 > cap - 40) return `${out}\n… and ${more} more\n`;
    out += `${line}\n`;
  }
  return out;
}

if (isMain(import.meta.url)) {
  /** @type {{ to?: string, source?: string, all?: boolean, root?: string } | null} */
  let a;
  try {
    ({ values: a } = parseArgs({ options: { to: { type: 'string' }, source: { type: 'string' }, all: { type: 'boolean' }, root: { type: 'string' } } }));
  } catch {
    a = null;
  }
  if (!a || (a.to !== undefined && !TAG.test(a.to)) || (a.source !== undefined && !SOURCE.test(a.source)) || (a.root !== undefined && !fs.existsSync(a.root))) {
    console.error(USAGE);
    process.exit(2);
  }
  try {
    const stand = whereItStands({ root: a.root ? path.resolve(a.root) : productRoot(), gh: (args) => ghText(args), to: a.to ? TAG.exec(a.to)?.[1] : undefined, source: a.source });
    console.log(standLines(stand, { all: a.all }).join('\n'));
  } catch (error) {
    console.error(`update-changes: ${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0]}`);
    process.exit(error instanceof Refused ? 2 : 1);
  }
}
