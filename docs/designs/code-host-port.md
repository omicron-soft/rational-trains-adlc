# The code-host port (#1582, #1997)

> **Status:** approved · **Issue:** #1582
>
> **Built so far:** part 1, the port, its GitHub implementation and the fake host (#1997); the queue and its helpers move onto it in #1998 and #1999.

The release queue's pull-request reads, checks and merge, behind one
interface, so a GitHub App (#1966), GitLab (#1967) and Forgejo (#1968) plug in
later without the queue knowing which host it talks to. Part 1 (#1997) is the
port and its GitHub implementation; the queue moved onto it in #1998 and its
helpers in #1999, with no change in behaviour.

## The operations

`lib/code-host/port.mjs` names the operations the queue uses, and only those:

| operation | what it answers | the `gh` call on GitHub |
|---|---|---|
| `field(pr, name)` | one field of a pull request: `head`, `state`, `title`, `branch` or `mergeCommit` | `gh pr view <pr> --json <field> --jq <path>` |
| `view(pr)` | the head commit, head branch and title in one read | `gh pr view <pr> --json headRefName,headRefOid,title` |
| `openPrs()` | the open pull requests, each with its number, title and head branch | `gh pr list --state open --limit 200 --json number,title,headRefName` |
| `files(pr)` | every path the pull request changes, a rename's old path too | `gh api --paginate repos/{owner}/{repo}/pulls/<pr>/files?per_page=100 --jq …` |
| `checks(sha)` | the checks at a commit, as `ci/ci-status.mjs`'s GitHub host reads them | that host's own calls |
| `releases(repo)` | the releases' tags, each draft or published | `gh release list --repo <repo> --json tagName,isDraft --limit 1000` |
| `setTitle(pr, title)` | nothing | `gh pr edit <pr> --title <title>` |
| `merge(pr, head)` | nothing; a merge commit only while the head is exactly `head` | `gh pr merge <pr> --merge --match-head-commit <head>` |

The tracker (issues, sub-issues, labels, comments) and CI are not here: they
are the next train's ports.

## A result or a refusal

Every operation answers `{ ok: true, value }` or a refusal,
`{ ok: false, op, reason, timedOut, indeterminate, cause }`; none throws, and
none hands back a raw `gh` string. `reason` is the runner's own words, so a
caller's message stays word for word; `cause` is what the runner threw.
`timedOut` says the runner stopped the call at its limit. `indeterminate` is
set on a write (a title or a merge): its answer does not settle whether it
landed, so the queue reads the pull request's state before it says nothing
was merged, as it does today.

## The GitHub implementation

`lib/code-host/github/pr.mjs`, `githubHost({ sh, gh })`: each operation is
the exact `gh` call the queue makes today, through the runner the caller
injects, `sh` (the queue's `liveSh`, with its time limits and retries) for
the pull-request calls and `gh` (`train/release-artifact.mjs`'s `ghOnce`, by
default) for the release list. The port is synchronous, as that runner is.

## The queue's helpers on the port (#1999)

`train/queue-notes.mjs` (`prAtHead`: `view`), `train/queue-ci.mjs`
(`publishHead`: `field(pr, 'branch')`; the candidate's CI: `checks`) and
`train/queue-artifacts.mjs` (`publishReleases`: `releases`) make no `gh pr` or
`gh release` call of their own. Each takes a `host`, by default
`githubHost` on the runner it is handed, so the queue's calls stay argv for
argv. A refusal is said in today's words: `prAtHead` puts its `reason` in the
same hold, and keeps refusing a view with no head commit; the others throw
its `cause`, the error the runner threw. The labels `carNoteRefusal` reads
are the tracker's, and stay a `gh issue` call.

## The queue on the port (#1998)

`train/release-queue.mjs` makes no `gh pr` call of its own either.
`releaseCar` takes a `host`, by default `githubHost` on the queue's `sh`, and
hands that one host to every step that reads or writes a pull request: the
PR's head at the start (`view`), the touches check (`openPrs`, then `files`
of each other car's PR), the push (`field(pr, 'branch')`), the release's
title (`field(pr, 'title')`, then `setTitle`), the wait for GitHub's head
(`field(pr, 'head')`), the merge at the tested head (`merge`), the state
read after it (`field(pr, 'state')`), the merge commit
(`field(pr, 'mergeCommit')`), the CI checks and the Authority's hold
(`train/queue-authority.mjs`'s `park`, which publishes the candidate). A
refusal throws its `cause`, so the merge whose answer was lost, the merge
stopped at its time limit and the state that cannot be read keep their words
and their `merged` mark. The `sh` seam stays: the queue's tests hand it in as
before, and the train's body, its sub-issues and the queue's comments on the
train stay the tracker's `gh issue` and `gh api` calls.

## The fake host and the contract test

`lib/code-host/fake.mjs`, `fakeHost(world)`: pull requests, checks and
releases in memory, with `fail` to make an operation time out or fail, and
`calls` to read what was asked. `ci/test/code-host-port.test.mjs` runs one
contract on both it and the GitHub implementation (the latter on a simulated
`gh`), and records the GitHub implementation's argv against the queue's
calls of today. `ci/test/queue-helpers-port-1999.test.mjs` runs the
helpers on the fake host, and `ci/test/queue-port-1998.test.mjs` the queue:
a car's merge, the release into `main` with its title, a held car, a merge
refused, stopped or unanswered, and the touches check, with no `gh pr` call
reaching the runner; it also fails on any `gh pr` call left in the queue.
