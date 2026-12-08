# Static analysis: rt-jscpd (copy-paste in Rational Trains)

> **Status:** superseded · **Issue:** #1256 · **Superseded by:** [jscpd](jscpd.md#in-the-systems-own-repository-878), #878

**Status:** **off** in the system's own repository since #878 (D2 of #889):
there [jscpd](jscpd.md#in-the-systems-own-repository-878) reads the root with
this same `.jscpd.json` and holds the duplicated lines in
`ci/static/system-baseline/jscpd.json`, so `rt-jscpd` would count the same
clones twice. Its baseline stays, in `off`, its counts unheld. It was ACTIVE
from #1256 (train 0.5.25, "Copies & Splits") until then, in **`enforce`** on
`duplicated-lines`, while the system was a folder of the first product; in a product it is
not applicable (`SYSTEM_ONLY`).

One of the tools of [Static analysis](../static-analysis.md), and one of the
two that read **the system's own code** rather than the product's (the other is
[rt-max-lines](rt-max-lines.md)). The rules every tool follows (the baseline
file, the three modes, what fails a run, how a baseline is lowered) are on that
page.

## Why it exists

Until #1256, `rational-trains/` had no duplication gate at all. The app's
[jscpd](jscpd.md) reads `<app>/src` (`<app>` is the app's folder, `RT_APP_DIR`) and nothing else, so 12 copies of one
timestamp parser grew in the system unseen (the L1 audit on #962, §2.3 and
§4.2). #1246 folded them into one; this tool keeps the next copy from arriving
quietly.

## What it looks for, and where

The same as the app's jscpd: a block that is in the code twice, **50 tokens or
more over 5 lines or more**, and the same binary (`jscpd` 5.3.3). The scope is
the system's own config, **`rational-trains/.jscpd.json`**:

| key | value | why |
|---|---|---|
| `path` | `.` | the system's folder; the adapter runs jscpd there |
| `minTokens`, `minLines` | 50, 5 | the app's threshold (the owner, 2026-10-13). A test fails if the two drift apart |
| `format` | `javascript`, `typescript` | code only (`.js`, `.mjs`, `.cjs`; no TypeScript today) |
| `ignore` | `**/test/**` | the tests, as the app leaves out `src/test`: a test repeats its setup on purpose |
| | `**/node_modules/**` | never the system's, but cheap to say |
| `noGitignore` | `true` | the cloud run's tree has no `.git`; a laptop and the cloud count the same files |
| `failOnEmpty` | `true` | a scan that read no file is an error, never "no copies" |

## The adapter

`rational-trains/ci/static/rt-jscpd.mjs` runs jscpd **in `rational-trains/`**
with that config, and reads the report with the app adapter's own reader
(`scan()` in `jscpd.mjs`), so the rules are the same:

| | what | held? |
|---|---|---|
| `duplicated-lines` | for each clone, its lines | **yes, by the ratchet** |
| `duplicated-tokens` | for each clone, its tokens | no (`reportOnly`, since #1714): counted, never held. The app's reason to hold tokens is Prettier, whose rewrapping moves a line count with no copy made (#1540); Prettier skips `rational-trains/` (`.prettierignore`), so the system's line count was never moved by a reformat and stays the held rule. Naming it was a raise, approved on Discussion #1697. 2,712 on `train/0.5.36`, against 382 lines |
| `clones` | the number of clones | no (`reportOnly`), as for the app |
| `percentage` (a metric) | the duplicated lines as a share of the lines scanned | no: shown, never compared |

**The system installs nothing in a product** (`rational-trains/package.json`:
its devDependencies serve its own repository alone, #2189), so jscpd is
the one the app installs, started from its `node_modules/.bin`
(`ctx.appBin('jscpd')`). That is the same coupling as every other tool of the
stage, and the first product's issue 1080
lists it.

## The baseline

`rational-trains/ci/static/system-baseline/rt-jscpd.json`: **the system's
folder, not the product's.** The product's baselines
(`rational-trains/ci/static/baseline/`) are the product's numbers, which #1080
hands to the product's side; this one stays with the system wherever it goes.

The first baseline is **471 duplicated lines in 44 clones (1.27% of 37,035
lines, 137 files)**, on `train/0.5.25` on 2026-10-21, after #1246 (one time
parser) and #1247 (the five largest files split). Nothing else was fixed.

The largest of them, for whoever pays it down:

| lines | where | what |
|---|---|---|
| 30 | `cloud-reviewer/claude-pr.mjs:387`, `cloud-reviewer/codex-train.mjs:161` | a child process run with a time limit, its output collected |
| 24 | `train/host-clock.mjs:84`, `train/watchdog.mjs:60` | the host-gap arithmetic, a second time |
| 18 | `lib/config.mjs:437`, `lib/product.mjs:136` | the command-line `main()` of a settings file |
| 13 × 6 | `quality/deploy-smoke.mjs:71` and `migration-ledger`, `heartbeat`, `lane-budget`, `usage`, `watchdog`, `preview-verify`, `release-queue` | the `isMain()` idiom ("run as a script, by any path") |
| 14 | `train/dispatch.mjs:1000`, `train/signal.mjs:1192` | the same idiom, with its first lines |

## Running it locally

```bash
node rational-trains/ci/static/run.mjs rt-jscpd
node rational-trains/ci/static/ratchet.mjs
```

It takes under a second. After `pnpm install` the numbers are the cloud's.
