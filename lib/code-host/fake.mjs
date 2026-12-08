// @ts-check
// An in-memory code host for tests (#1997): one world of pull requests, checks and releases, held to the same contract
// as the GitHub implementation.
import { createHash } from 'node:crypto';

import { attempt } from './port.mjs';

/** @typedef {import('./port.mjs').CodeHost} CodeHost */
/** @typedef {import('./port.mjs').Op} Op */
/** @typedef {{ path: string, previous?: string }} FakeFile */
/** @typedef {{ number: number, head: string, state: string, title: string, branch: string, base?: string, mergeCommit?: string | null, files?: FakeFile[] }} FakePr */
/** @typedef {{ name: string, state: 'passed' | 'failed' | 'pending' }} FakeCheck */
/**
 * `fail` makes an operation throw before it acts: `timeout` as a runner that stopped it at its limit, `error` as any other.
 * @typedef {{ prs?: FakePr[], checks?: Record<string, FakeCheck[]>, releases?: { tag: string, draft: boolean }[], fail?: Partial<Record<Op, 'timeout' | 'error'>> }} World
 */

const CONCLUSION = Object.freeze({ passed: 'success', failed: 'failure', pending: 'in_progress' });

/** @param {World} world @returns {Readonly<CodeHost & { calls: unknown[][] }>} */
export function fakeHost(world = {}) {
  const w = structuredClone(world);
  /** @type {unknown[][]} */
  const calls = [];
  const find = (/** @type {number} */ pr) => {
    const found = (w.prs ?? []).find((p) => p.number === Number(pr));
    if (!found) throw new Error(`no pull request #${pr}`);
    return found;
  };
  /** @template T @param {Op} op @param {unknown[]} args @param {() => T} fn */
  const answer = (op, args, fn) => {
    calls.push([op, ...args]);
    return attempt(op, () => {
      const kind = w.fail?.[op];
      if (kind === 'timeout') throw Object.assign(new Error(`${op} did not finish in time and was stopped`), { timedOut: true });
      if (kind === 'error') throw new Error(`${op} failed`);
      return fn();
    });
  };
  /** @param {FakePr} p @param {string} name @returns {string} */
  const valueOf = (p, name) => {
    switch (name) {
      case 'head':
        return p.head;
      case 'state':
        return p.state;
      case 'title':
        return p.title;
      case 'branch':
        return p.branch;
      case 'base':
        return p.base ?? '';
      case 'mergeCommit':
        return p.mergeCommit ?? '';
      default:
        throw new Error(`a pull request has no field ${name}`);
    }
  };
  return Object.freeze({
    calls,
    field: (pr, name) => answer('field', [pr, name], () => valueOf(find(pr), name)),
    view: (pr) => answer('view', [pr], () => ({ head: find(pr).head, branch: find(pr).branch, title: find(pr).title })),
    openPrs: () => answer('openPrs', [], () => (w.prs ?? []).filter((p) => p.state === 'OPEN').map((p) => ({ number: p.number, title: p.title, branch: p.branch }))),
    files: (pr) => answer('files', [pr], () => (find(pr).files ?? []).flatMap((f) => [f.path, ...(f.previous ? [f.previous] : [])])),
    checks: (sha) => answer('checks', [sha], () => (w.checks?.[sha] ?? []).map((c) => ({ name: c.name, sha, state: c.state, conclusion: CONCLUSION[c.state], url: '' }))),
    releases: (repo) => answer('releases', [repo], () => (w.releases ?? []).map((r) => ({ tag: r.tag, draft: r.draft }))),
    setTitle: (pr, title) =>
      answer('setTitle', [pr, title], () => {
        find(pr).title = title;
        return null;
      }),
    merge: (pr, head) =>
      answer('merge', [pr, head], () => {
        const p = find(pr);
        if (p.state !== 'OPEN') throw new Error(`pull request #${pr} is ${p.state}`);
        if (p.head !== head) throw new Error(`pull request #${pr}'s head is ${p.head}, not ${head}`);
        p.state = 'MERGED';
        p.mergeCommit = createHash('sha1').update(`merge ${pr} ${head}`).digest('hex');
        return null;
      }),
  });
}
