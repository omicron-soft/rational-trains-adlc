# Static analysis: rt-max-lines (long files in Rational Trains)

> **Status:** built · **Issue:** #1256

**Status:** ACTIVE since #1256 (train 0.5.25, "Copies & Splits"). The tool is
in **`enforce`** on `max-lines`: in the system's own repository, a car that
makes a file of the system grow past 800 lines of code fails its cloud test
run. Where the system is a product's `rational-trains/`, the tool is not
applicable (`SYSTEM_ONLY`).

One of the tools of [Static analysis](../static-analysis.md), and one of the
two that read **the system's own code** rather than the product's (the other is
[rt-jscpd](rt-jscpd.md)).

## Why it exists

The app's long files are held by the `max-lines` rule of [eslint](eslint.md),
which reads `<app>/src` (`<app>` is the app's folder, `RT_APP_DIR`) only. `rational-trains/` had no such limit until
#1247 split its five largest files below 800. This tool holds the line #1247
drew.

## What it counts

ESLint's own `max-lines` rule, with **the app's limit: 800 lines of code, blank
lines and comments not counted** (the owner, 2026-10-13), over **every** `.js`,
`.mjs`, `.cjs`, `.ts` and `.mts` file of `rational-trains/`, its tests
included (the app's limit covers its `src/test` too).

**A `.ts` or `.mts` file is read as the JavaScript Node runs** (#306): the
config's processor hands ESLint the text `lib/strip-types.mjs` returns (Node's
own `stripTypeScriptTypes`, types replaced by blanks, every line where it was)
as one block, which ESLint's default parser reads. Type-only lines are blank,
so they are not lines of code: 900 lines of an `interface` beside a short
function pass, 801 lines of typed code fail at the 801st, as in a `.mjs`. A
file Node will not strip (an `enum`) is one `eslint/fatal`. No TypeScript
parser is needed, so a product's copy reads `.ts` with nothing more installed.

The config is the system's own, **`rational-trains/eslint.config.mjs`**: that
one rule and nothing else. It is not a linter for the system: nothing runs it
as a lint lane, and it imports nothing but its helper `lib/strip-types.mjs`
(which imports `node:module` alone), because the system installs nothing in a
product. ESLint is the one the app installs, started from its
`node_modules/.bin` (`ctx.appBin('eslint')`); in the system's own repository,
whose app is its root, it is the system's own devDependency (#2189), so the
limit is still checked there. A test fails if the limit drifts from the app's.

The adapter, `rational-trains/ci/static/rt-max-lines.mjs`, runs ESLint **in
`rational-trains/`** and reads its JSON with the app adapter's own reader
(`lint()` in `eslint.mjs`):

| rule | what | held? |
|---|---|---|
| `max-lines` | one finding per file above the limit | **yes, by the ratchet** |
| `suppressed-max-lines` | the findings a disable comment suppressed | **yes, at 0**: a comment is no way round the limit. A decided exception is a raised baseline, said in its PR |
| `eslint/fatal` | a file ESLint could not parse, which no rule saw | yes, at 0, like every rule the baseline does not name |
| `files` (a metric) | how many files ESLint read | no |

**Inline configuration is off** (#1385, the close-out of train #1252). With it
on, `/* eslint max-lines: off */` turned the rule off for its file with no
finding and no suppression, so both counts stayed at baseline and a long file
got through. Now no comment does anything: a 900-line file that says
`/* eslint max-lines: off */` or `/* eslint-disable max-lines */` is a
`max-lines` finding like any other, and `suppressed-max-lines` stays 0 (a
real-ESLint fixture test in `ci/test/system-gate-1256.test.mjs` holds both).
It is off twice: `linterOptions.noInlineConfig: true` in the config, and
`--no-inline-config` on the adapter's command. The second also keeps ESLint
from warning about every directive comment in the system's code (each such
warning has no rule, so it would be a finding held at 0); the first keeps the
config honest if it is ever run without the flag. `suppressed-max-lines` stays
counted as the net should inline configuration ever come back on.

A disable comment for a rule this config does not turn on would do nothing
here, and nothing reports it: that would be a finding about the config, not
the code. The one there was (`ci/report.mjs`) went with #880, whose own lint
has inline configuration off too.

## The baseline

`rational-trains/ci/static/system-baseline/rt-max-lines.json`, in the system's
own folder for the reason [rt-jscpd](rt-jscpd.md#the-baseline) gives.

The first baseline is **1 file**, on `train/0.5.25` on 2026-10-21, after #1247:
the test `cloud-reviewer/test/train-dispatch.test.mjs` (1,476 lines of code).
The nearest below the limit are `train/ambulance.mjs` (780),
`train/signal.mjs` (764) and `cloud-reviewer/car-report.mjs` (742): the next
change that grows one of them by a few dozen lines is the one the gate stops.
Splitting that test lowers the baseline to 0.

## Running it locally

```bash
node rational-trains/ci/static/run.mjs rt-max-lines
node rational-trains/ci/static/ratchet.mjs
```

About seven seconds. After `pnpm install` the numbers are the cloud's.
