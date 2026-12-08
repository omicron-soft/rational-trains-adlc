// @ts-check
// After the queue tags a release: its artifact published and verified, then each earlier release's from FIRST that has none (#943).
import { compareVersions, releaseRepo, TAG } from '../ci/copy-refresh.mjs';
import { githubHost } from '../lib/code-host/github/pr.mjs';
import { repoOf } from '../lib/config.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { ghOnce, publishArtifact, verifyArtifact } from './release-artifact.mjs';

/** The last release before the bridge (#922 row 14): every release from it on carries its artifact. */
const FIRST = '0.7.23';

/** @typedef {import('./release-artifact.mjs').Gh} Gh */
/** @typedef {import('../lib/code-host/port.mjs').CodeHost} CodeHost */
/** @typedef {import('../lib/code-host/port.mjs').Refusal} Refusal */
/** @typedef {(cmd: string, args: string[]) => string} Sh */

/** @param {unknown} error */
const why = (error) => String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 200);

/** @param {string} tag */
const versionOf = (tag) => /** @type {string} */ (TAG.exec(tag)?.[1]);

/** The tags at `from` from `first` up to `version`, oldest first, with no published release. @param {{ sh: Sh, host: CodeHost, repo: string, from: string, first: string, version: string }} o */
function unpublished({ sh, host, repo, from, first, version }) {
  const tags = sh('git', ['ls-remote', '--tags', '--refs', from]).split('\n').map((line) => line.split('\t')[1]?.replace(/^refs\/tags\//, '') ?? '').filter((t) => TAG.test(t));
  const listed = host.releases(repo);
  if (!listed.ok) throw (/** @type {Refusal} */ (listed).cause);
  const released = new Set(listed.value.filter((r) => !r.draft).map((r) => r.tag));
  const due = tags.filter((t) => compareVersions(versionOf(t), first) >= 0 && compareVersions(versionOf(t), version) < 0 && !released.has(t));
  return [...new Set(due)].sort((a, b) => compareVersions(versionOf(a), versionOf(b)));
}

/**
 * Never throws: a failure is one `!!` line, and the release stands, as a tag that failed does (release-tag.mjs).
 * @param {{ tag: string, sh: Sh, log: (line: string) => void, repo?: string, from?: string, gh?: Gh, host?: CodeHost, first?: string }} o
 * @returns {string[]} the tags whose artifact is published and verified
 */
export function publishReleases({ tag, sh, log, repo, from, gh = ghOnce, host = githubHost({ sh, gh }), first = FIRST }) {
  if (!TAG.test(tag)) {
    log(`== ${tag} is the system's tag beside a product: an artifact is published only where the system is the repository's root`);
    return [];
  }
  const hand = (/** @type {string} */ t) => `node ${systemPrefix()}train/release-artifact.mjs --publish --tag ${t}, then --verify --tag ${t}`;
  let source;
  try {
    source = { repo: repo ?? repoOf(), from: from ?? releaseRepo(repo ?? repoOf()) };
  } catch (error) {
    log(`!! the artifact of ${tag} was not published (${why(error)}); the release stands: ${hand(tag)}`);
    return [];
  }
  let tags = [tag];
  try {
    tags = [tag, ...unpublished({ sh, host, ...source, first, version: versionOf(tag) })];
  } catch (error) {
    log(`!! the releases from v${first} before ${tag} were not checked for an artifact (${why(error)}); they stand: for each with none, ${hand('v<version>')}`);
  }
  const done = [];
  for (const t of tags) {
    try {
      publishArtifact({ tag: t, ...source, gh, log });
      if (verifyArtifact({ tag: t, ...source, gh, log }).ok) done.push(t);
    } catch (error) {
      log(`!! the artifact of ${t} was not published (${why(error)}); the release stands: ${hand(t)}`);
    }
  }
  return done;
}
