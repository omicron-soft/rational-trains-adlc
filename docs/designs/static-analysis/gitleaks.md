# Static analysis: gitleaks (secrets in the history and in every car)

> **Status:** built · **Issue:** #673

**Status:** ACTIVE since #673 (cart #857, 🛒 Secret Scan, 0.5.21.3), in
`enforce` with every rule at 0. gitleaks 8.30.1 scanned the whole git history
once, and scans every car's commits and the tree under test in every cloud
test run. **A new leak fails the run.**

One of the tools of [Static analysis](../static-analysis.md), which has the
rules every tool follows: the baseline file, the three modes, what fails a run.
This page has what is gitleaks' own.

## What it looks for

Keys, tokens and passwords that were ever committed: a GitHub token, a Google
API key, a JWT, a private key, a `password = "…"`, and the rest of gitleaks'
[default rules](https://github.com/gitleaks/gitleaks/blob/master/config/gitleaks.toml),
222 of them in 8.30.1, each a pattern for one service's credentials and some with
an entropy threshold. Nothing is added to them here.

It is the free equivalent of GitHub's own secret scanning, which needs Advanced
Security on a private repository. Semgrep's `generic/secrets` rules
([semgrep](semgrep.md)) look at the tree for a few services; gitleaks looks at
**the commits** for all of them, which is where a leak lives once it is pushed:
a secret removed in the next commit is still in the history, and in every clone.

## Nothing it prints carries a value

The owner's go box on #857: nothing printed, committed, posted or journaled may
carry a secret's value. So:

- **Every scan runs with `--redact`.** gitleaks then writes `REDACTED` in place
  of the value in its report.
- **The adapter reads only a finding's rule, file and line** (and, for a
  commit, the commit). The match, the line's text, the author and the rest of
  the report are never read on. The report stays in the tool's scratch folder,
  which the stage removes.
- **A report that holds a value that is not redacted is refused**: the tool
  then did not run, rather than read it.
- What reaches the run's result, the report page, `summary.json` and the store
  (`static_findings`) is the rule, the count and the places. A place is a file
  and a line, never text.
- An issue for a real secret names the rule, the file and the commit, never the
  value (#1265 is the model).
- Errors never quote the code: a message names a commit, a file or a count,
  never a line of the patch (a line is content, and content can be the secret).

**What is not redacted is the input**, which has to be read to be scanned.
The tree goes up to the cloud run as it is, as it always has; the branch's
commits (below) go up beside it, as the lines they added. Both land in the
same place, the project's own Cloud Build staging bucket, read by the build's
own service account, and both pass the upload's secret check first
(`pack_source` in `rational-trains/ci/lib.sh`), which refuses the upload, and
so fails the run, on the kinds of secret it knows. The commits file adds no
new reader: only the lines a branch added and removed again, which its push
puts on GitHub anyway. The staging bucket has no lifecycle rule (seen on
2026-10-20; soft delete 7 days), so uploads are kept until someone deletes
them: true of every cloud run's tree since #468, and a bucket setting is not
this car's to change.

## The files

| file | what it is |
|---|---|
| `.gitleaks.toml` | gitleaks' settings: its default rules, and what is not a leak, each allowlist with its reason in `description` |
| `.gitleaksignore` | the **history baseline**: gitleaks' fingerprints (`<commit>:<file>:<rule>:<line>`) of real secrets already in the history, each with the issue that handles it |
| `rational-trains/ci/static/gitleaks.mjs` | the adapter, the commits' staging (`--stage`) and the history scan by hand (`--history`) |
| `rational-trains/ci/static/baseline/gitleaks.json` | the mode, `enforce`, and no rule: every rule is allowed 0 |
| `rational-trains/ci/test/gitleaks.test.mjs` | its tests: on a stand-in gitleaks, on throwaway git repositories, and on the real binary where it is installed |

Both gitleaks files are its own formats at the repository's root, so a scan run
by hand (`gitleaks git .`) reads the same settings as the cloud run.

## Where it runs

**Only in the runner image** (`rational-trains/ci/test-runner.Dockerfile`): gitleaks is one
binary, downloaded from its GitHub release and checked against the SHA-256 in
the release's checksums file when the image is built. Its default rules are
compiled into it, so the version pins the rules as well. It needs no network.

A cloud run scans two things, beside each other, in a few seconds (5 s on a laptop):

1. **The tree under test**, as it was uploaded (`gitleaks dir`): the tracked
   files, uncommitted changes included, and the untracked files git does not
   ignore.
2. **The branch's commits.** The cloud run's tree has no `.git`, so
   `rational-trains/ci/cloud-test.sh` works them out on the laptop, as it does the flag
   guard's context: every commit between the branch's merge base and `HEAD`,
   merges left out, as the lines each commit **added**, each at its line
   number (`git rev-list`, then each commit's `git show -p -U0` on its own,
   the patch `gitleaks git` reads too; one at a time, so no byte of one
   commit's content can be read as the start of the next). They go
   up beside the tree as `rational-trains/ci/gitleaks-commits.json` (gitignored, never
   committed, and scanned by the upload's own secret check like every other
   file). The adapter writes them out as one folder per commit and scans that.
   So a secret a car added and removed again, which the tree no longer shows,
   still fails the run.
   - The merge base is the flag guard's: the PR's base for a car (the train
     branch), `main` for a train branch, the nearest branch before a PR is open.
   - At most 20 MB of added lines go up; past that, files are left out and
     counted (`files-cut`).
   - When the commits cannot be worked out (no merge base), the wrapper says
     so, the tree is still scanned, and the metric `commits-known` is 0.
   - An **approved made-up fixture** is the one thing redacted in them (below).

### Approved made-up fixtures (#2178)

A commit a branch cannot drop can hold a value the upload's scrub refuses: a
locked test's revision stays in the car's history (#1748's history rule), so a
made-up `NTFY_TOPIC` value that its first revision wrote and its second
removed would refuse every upload of that car for good (#2104). Such a value
is let go by an approval, and by nothing else:

- **The approval** is an entry of `APPROVED_FIXTURES` in
  `rational-trains/ci/static/gitleaks.mjs`: the full commit id, the path, the
  span's first line, the SHA-256 of the span's lines joined by `\n`
  (`spanHash`), and the reason. It is code, so a reviewer reads each one.
- **Its scope is one span**: an added line of that commit's file that the
  scrub matches (`holdsSecret`), at that line, with that hash. A private key's
  header spans its whole block, body and end marker included, or to the
  file's last added line when it has no end marker; the hash covers the whole
  span. Another commit, line or content, or an approval of the header alone,
  matches nothing.
- **What goes up**: each line of the span becomes
  `[an approved made-up fixture, redacted by gitleaks.mjs]` at its own line
  number, and the commits file counts the spans (`redacted`). The stage
  prints `redacted: N`.
- **Everything else still blocks**, in a test file or not: a path never
  establishes that a value is made up. The upload refuses the commits file
  and names each place as `<commit>:<file>:<line>`, never its text; the line
  stays in the commits, so the commits scan of a local run finds it too.
- **The cloud run reads them back**: the metric `redacted` is the count, and
  a commits file whose redacted line sits in a commit and file no approval
  names is refused.

A real secret is never approved: it is rotated (below).

A local run (`node rational-trains/ci/static/run.mjs gitleaks`) works the commits out with
git itself and drops findings in files git ignores, which a cloud run never
has. It needs gitleaks on the `PATH`.

## The rules, and the baseline

| rule | what it is | held |
|---|---|---|
| each of gitleaks' rule ids (`generic-api-key`, `github-pat`, `jwt`, …) | one finding in the tree or in a commit | **yes, at 0** |
| `suppression-without-reason` | an allowlist of `.gitleaks.toml` with no `description`, or an entry of `.gitleaksignore` with no comment line above it | **yes, at 0** |

The baseline names no rule, so every rule is allowed 0: **any finding fails the
run.** That is the difference from the other tools, whose baselines hold
counts of old findings. There is no old finding to hold here: the history's are
handled below, and the tree had none.

| metric | definition |
|---|---|
| `commits` | the commits scanned |
| `commits-known` | 1 when the branch's commits were known (uploaded, or worked out locally), 0 when only the tree was scanned |
| `files-cut` | files of those commits left out for the 20 MB limit |
| `redacted` | approved made-up fixture spans redacted in those commits (#2178) |

The places: a finding in the tree is `<file>:<line>`; one in a commit is
`<commit, 8 characters>:<file>:<line>`, in gitleaks' own order.

## When it fails a run

```
!! gitleaks · github-pat: 1 finding, the baseline allows 0 (+1)
      none of its places is in a file this branch changed; its places: 1a2b3c4d:<app>/src/api.js:12
```

- **A real secret:** it is in a commit, and that commit reaches GitHub once the
  branch is pushed. **Rotate it first** (a key that was committed is a key that
  leaked), then remove it from the code. If the branch was already pushed,
  removing it from the code does not remove it from the history: say so to
  the owner, whose decision a history rewrite is.
- **Not a secret** (a test fixture, a value public by design): add an
  allowlist to `.gitleaks.toml` with its reason, as narrow as it goes: the
  file's path and only the rule that fired (`targetRules`). Never a whole
  folder for every rule.
- **Inline `gitleaks:allow` comments are not obeyed** (`--ignore-gitleaks-allow`):
  a reason cannot be required of them. `.gitleaks.toml` is the one place.
- Never `--raise` the baseline for this tool.

## Allowlist paths, and the run's own files

Three scans read `.gitleaks.toml`, and they name a file in two ways: the
history scan and the tree scan from the root (`<app>/src/x.js`, `<app>` being the app's folder, `RT_APP_DIR`), the
commits scan after its commit (`<commit>/<app>/src/x.js`). So a path in
`.gitleaks.toml` starts with **`(^|/)`**, and lets the file go wherever it
is named: a test fixture is in the tree, in the commit that added it and in
the history. A test holds the file to it: no path there is anchored with `^`.

**The run's own files are let go by the tree scan alone**, never in
`.gitleaks.toml`: the runner image's `node_modules`, the `<app>/.env`
the run writes from the `ci-app-env` secret (the dev Supabase URL and its
public anon key; it is never committed), the run's `report/` folder, and
`rational-trains/ci/gitleaks-commits.json` itself, which the commits scan reads
on its own. They are `runFiles()` in the adapter (the app folder from `rational-trains.product.conf`), which appends them to a
copy of `.gitleaks.toml` for the tree scan. In `.gitleaks.toml` they would
also apply to the history scan, and let go a secret that was ever committed at
one of those paths, the one place a `.env` is most likely to leak (#673
review). Appended to a copy, not `[extend] path = …`: gitleaks 8.30.1 does not
carry an extended file's allowlists over (measured), and the fixtures' would be
lost.

## The first scan of the whole history (2026-10-20)

gitleaks 8.30.1, default rules, `--redact`, over every branch and tag on
`origin` (`--log-opts="--remotes=origin --tags"`): 12 findings in 5 rules, in 9
seconds.

| what | findings | where it went |
|---|---|---|
| test fixtures of the redaction tests, the analytics privacy doctrine, the end-to-end redactor and the dispatcher's watch: made-up tokens that prove a redactor cuts them | 10 | `.gitleaks.toml`, one allowlist per file, for the rules that fired, each with its reason |
| the landing page's Web3Forms access key (#7): public by design, served in every visitor's page, and it can only send the form to its own inbox | 1 | `.gitleaks.toml`, for that one commit and file |
| a Google API key in the Flatlogic scaffold's commented-out map (#23), most likely the vendor's own | 1 | `.gitleaksignore`, and **#1265** for the owner |

The real one did not stop the cart (the owner's go box on #857): it went into the
history baseline so the run stays green, and its issue asks the owner whether the
key is ours to rotate. Rotation and any history rewrite are his.

Since then, one more value known to be safe: the first product's PostHog project's public
token (`phc_…`) in `functions/api/notify.js` (#1470), let go for that value in
that file only, so a personal key (`phx_…`) there would still fail.

The tree as it stood had **no finding** beyond the same fixtures, so the
baseline is empty.

The Supabase anon key is not in the history at all: it lives in the
gitignored `.env`, which the cloud run writes for itself (above).

## Scanning the history again

After the pin moves (new default rules can find old things), or whenever the
history is in question:

```bash
GITLEAKS_BIN=/path/to/gitleaks node rational-trains/ci/static/gitleaks.mjs --history
```

It scans every branch and tag on `origin` with both files, redacted, and prints
each **new** finding as its rule and fingerprint, never its value, exiting 1
when there is one. A real one: an issue for the owner (P1, `rational-trains` and
`ops`, never `blocks-trains`), then its fingerprint into `.gitleaksignore`
under a comment naming the issue. A safe one: an allowlist with its reason.

## Moving the pin

`GITLEAKS_VERSION` and `GITLEAKS_SHA256` in the Dockerfile, from the release's
`gitleaks_<version>_checksums.txt` (the `linux_x64` archive). Then, in the same
PR: the cloud run (the image is rebuilt by itself) and `--history` with the new
binary, and whatever either finds handled as above. The tests run the real
binary in the runner lane, so a `.gitleaks.toml` the new version cannot load
fails the run.

## What it cannot see

- **A secret no rule has a pattern for**, such as a password with no telling
  name around it.
- **A merge commit's own resolution**: merges are left out, as `git log -p`
  leaves them out without `-m`.
- **A branch's commits when they could not be staged** (no merge base, or the
  staging itself failed): the wrapper warns, the tree alone is scanned, and
  `commits-known` says 0. It is a metric, not a held rule, so it fails nothing,
  as a tool that did not run fails nothing on a car's run (a known issue of
  #857; a release fails without an enforced tool's result).
- **The history in a cloud run**: the build has no `.git`, so the whole history
  is scanned by hand (above), not in every run. Every car's commits are, and
  those are how the history grows.
