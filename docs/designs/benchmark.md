# The benchmark: RTB, the Rational Trains Benchmark

> **Status:** built · **Issue:** #786

RTB is the factory's own reference number (#786): one figure per release,
re-measured on the same frozen tasks, so a later release can be compared with
an earlier one. It measures **the factory**, the whole line around a model,
and keeps the model apart: three arms on the same model (A, the bare agent;
B, the factory core; C, the whole line), and the headline is arm C's resolved
rate with its regressions and abstentions beside it. Arm C is a later part of
#786; this page has the set, arm A, arm B, the journal's table, the scoring
and the RTB line.

## The set and its freezing (#787)

A number is comparable only if its tasks never change. `RTB-1` is picked once
and frozen in `quality/bench/rtb-1.json`:

- **The source** is SWE-rebench (Nebius): real Python issues, each in a
  Docker image, judged by hidden tests. The leaderboard's dataset,
  `nebius/SWE-rebench-leaderboard`, is read first: every monthly split
  labelled on or before the window's end month, since a split's label bounds
  none of its tasks' dates (`2026_03` holds tasks created up to 2026-05-12)
  and the created date alone filters (#865); when it holds fewer tasks than
  asked, the full set,
  `nebius/SWE-rebench`, is read instead. The manifest names the dataset, its
  revision and the splits read.
- **After the model's release.** A task enters only if it was created after
  the model's release date (`--model-release`) and inside the window, so the
  model cannot have seen it. Nothing checks this for a newer model run on
  the same set: compare its release date with the set's window by hand, since
  a model released after a task was created may have seen it.
- **A published image with its digest.** Only images under `swerebench/`, and
  only those Docker Hub gives a digest for; a task without one is dropped and
  named in the manifest's `dropped` list. The digest, not the tag, is what an
  evaluation pulls.
- **A deterministic sample** of 30 to 50 tasks: every eligible task is ranked
  by `sha256(seed, instance id)` and the first ones with a digest are kept.
  The seed is written in the manifest, so the same source and seed give the
  same set.
- **Per task:** the instance id, repository, base commit, image and digest,
  the created date, and the SHA-256 of the FAIL_TO_PASS and PASS_TO_PASS
  lists. The lists themselves are read at evaluation and never shown to an
  arm.
- **A public test recipe per task:** the command, the working directory
  (`/testbed`), the environment and a timeout, with its source and its
  baseline status. It is the dataset's `install_config.test_cmd` with every
  file and test selector removed (a path, a `file.py::test` id, a file the
  test patch touches, and an option such as `--deselect` whose value was
  one), so it runs the repository's own suite and never points at the
  hidden tests. A command that would still name a hidden test, or no command
  at all, is no recipe: the task carries `abstain` with the reason, and the
  gate of #790 reads it as an abstention, never as a passing gate. The
  baseline at the base commit is measured when the image is pulled (#790),
  never here.

```
node quality/bench/rtb-set.mjs --select --window <from>..<to> --model-release <date> --count <30-50> [--seed RTB-1] [--set RTB-1] [--out quality/bench/rtb-1.json]
node quality/bench/rtb-set.mjs --verify
```

**The set's name** is `--set` (default `RTB-1`) or the `--out` file's
basename, and it is written into the manifest as `set`, which every run and
journal row of the set carries: `--set RTB-2` writes `quality/bench/rtb-2.json`,
`--out <dir>/rtb-2.json` names the set `RTB-2`, and the two given apart
(`--set RTB-2 --out rtb-1.json`) are refused (#865).

`--select` refuses to write over an existing manifest, and refuses when fewer
tasks qualify than asked, naming the newest task date it read. `--verify`
re-reads the source and fails on any drift: a task gone, a base commit, an
image, a digest, a created date or a hidden list's hash changed. A new dataset
revision with the same tasks is a note, not a failure. **The manifest is never
edited after it lands**: a later set (`RTB-2`, for example SWE-bench Pro
across languages) is a new file beside it.

Rows are read through the Hugging Face dataset viewer's JSON API
(`datasets-server.huggingface.co`) and digests through Docker Hub's public tag
API; neither needs a credential. The test (`cloud-reviewer/test/rtb-set.test.mjs`)
runs on a stand-in dataset and never reaches the network or pulls an image.

### The first selection (2026-11-09): no task qualifies yet

The set is measured on the train's model, Claude Opus 5.5. On 2026-11-09 the
newest task the leaderboard's dataset holds was created on 2026-05-12 (its
last split, `2026_03`), and the full set ends on 2025-04-30; Opus 5.5 was
released after both. So no task on Hugging Face qualifies, and `--select`
refuses rather than freeze a set the model may have seen. The leaderboard's
July 2026 split is published on Harbor Hub instead
(`ibragim-badertdinov/swe-rebench-07-2026`), which this tool does not read.
Freezing `RTB-1` waits for the owner's choice: a source with tasks created
after the model's release, or the release date to measure against.

## Arm A: the bare agent (#788)

Arm A is the baseline every other number is measured against, and the
calibration against SWE-rebench's published Claude Code row on the same
tasks: one headless Claude Code session per task, with the model and effort
of the factory's developers and nothing of the factory around it.

```
node quality/bench/arm-a.mjs --set rtb-1 --model claude-opus-5-5 --effort high --runs 3 --out <dir> [--tasks <id,id>] [--timeout 3600]
```

`--set` is a set's name (`quality/bench/<name>.json`) or a manifest's path.
Per task and repetition:

1. **The issue text** is read from the set's source dataset by instance id
   (`problem_statement` alone). A row whose FAIL_TO_PASS or PASS_TO_PASS no
   longer hashes as the manifest froze it is no issue: the task fails, named.
2. **The container**: the image is pulled **by its digest**, its `/testbed`
   is copied into a scratch worktree, which must be at the task's base
   commit, and the container starts with that worktree mounted at `/testbed`
   and **no network** (`--network none`).
3. **The history after the base goes**: every ref the base commit cannot
   reach (a later branch or tag), `ORIG_HEAD`, `FETCH_HEAD` and the reflogs
   are deleted and their objects pruned, so `git log --all` in the container
   cannot show the fix or its tests.
4. **The session**: `claude -p` in the worktree, the prompt on stdin, in a
   **`CLAUDE_CONFIG_DIR` and `HOME` of its own** (never the operator's
   `~/.claude`, its hooks, skills or MCP servers), `--restricted` with the
   file tools alone (Read, Edit, Write, Glob, Grep), and one more tool:
   `run`, served by `quality/bench/container.mjs --serve <container>` (MCP on
   stdio, `--strict-mcp-config`), which runs a bash command **inside the
   task's container**, so the agent runs the repository's own tests in its
   real environment. The session stops at `--timeout`, with every process it
   started. A session whose `system/init` event does not list the
   `container` tool as connected fails: without it, it is no arm A run.
5. **The patch** is the worktree's change since it was copied (new files
   included), taken on a private git index outside the worktree. That index
   starts from the base commit's tree, so a tracked file `.gitignore` matches
   stays in the comparison and in the patch (#865), and the diff is taken in
   plain `a/` `b/` form (no colour, external diff or textconv), whatever the
   image's own settings say.
6. **The container is removed**, and the scratch worktree with it.

**What the agent never sees:** `hints_text`, the test patch, FAIL_TO_PASS and
PASS_TO_PASS (the prompt is built from the issue text alone, and a test reads
it), and the set's public test recipe, so arm A does not depend on the
recipe's stripping (#846). Its only network is the model's API; the
harness itself reads the dataset and pulls the image.

**The output**, in `--out`, never written over (a second run into the same
folder refuses):

- `A.r<k>.predictions.jsonl`: per repetition, SWE-bench's prediction lines
  (`instance_id`, `model_name_or_path`, `model_patch`), at most one per
  instance; a task with no patch has no line.
- `A.r<k>/<instance>.trajectory.jsonl`: per task and repetition, the
  session's `stream-json` events.
- `run.json`, the run manifest (`schema: rtb-run/1`), written after every
  task: the set, its file and SHA-256, the selected tasks, the arm, the
  model, the effort, the configuration (tools, flags, timeout), the version
  stamps (`rt_version`, `methodology_version`, Claude Code's version), and per
  repetition its **evaluator run id** (`rtb-1-a-r<k>-<start time>`, distinct
  per repetition and per run), its predictions file and every task: its
  status, the reason, the set's recipe abstention, its trajectory, the
  patch's SHA-256, and cost, tokens and seconds per step (`container`,
  `history`, `agent`, `patch`, `cleanup`). A cost the session did not report is
  unknown (`null`), never $0.

A task's status is `predicted`, `abstained` (the agent left the tree
unchanged) or `failed` (no image, a base commit that does not match, a
session that crashed, ran past its timeout or had no container tool, a
drifted row), with its
reason. Every selected task stays in `run.json`, whatever its status:
arm B (#790) keeps this contract and extends it, and scoring (#791) reads it
beside the predictions.

**To run it** (the train's manual tail, never a car's test): Docker and
`claude` on the `PATH`, and the session's login in the environment as
`ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` (its fresh config folder
holds none); nothing else of the operator's environment reaches it. The
test (`cloud-reviewer/test/rtb-arm-a.test.mjs`) runs a stand-in `claude` and
a stand-in `docker` on a stand-in manifest: no model, no image, no network.

## Arm B: the factory core (#790)

Arm B is arm A's developer with the factory's review discipline around it:
on the same task, model and effort, the patch goes through every per-car
reviewer, the verification, the ladder and the gate on the repository's own
tests before it is final. Arm B minus arm A is what the review and the gates
add.

```
node quality/bench/arm-b.mjs --set rtb-1 --model claude-opus-5-5 --effort high --runs 3 --out <dir> [--tasks <id,id>] [--timeout 3600] [--reviewers sonnet,deepseek_agentic]
```

The flags are arm A's, and `--reviewers` (the journal's keys) replaces the
deployment's `RT_CAR_REVIEWERS` for the run. It must name `sonnet`, whose
review the ladder counts; `codex` has no local path and is refused. Per task
and repetition, with the task's container up from the first step to the last:

1. **No recipe, no run.** A task the set gives no public test recipe (its
   `abstain`) is abstained before its container starts: the gate could never
   judge its patch, so nothing is paid for.
2. **The baseline**: the recipe runs once at the base commit, before the
   session. A recipe that fails there, a broken one (#846: a runner path
   stripped as a selector leaves `-rA`) or a suite already red, is abstained
   with its exit code: no gate can tell a patch's failure from the base's.
   A passing baseline's leftovers are undone before the session (#865): the
   container gives its files back, new untracked files go and changed tracked
   ones are restored, so the tree is the base again and the patch holds only
   the developer's change; a leftover the restore cannot undo fails the task.
3. **The developer**: arm A's runner, unchanged (the same prompt, tools,
   container tool, private config and timeout), and the patch it leaves.
4. **Round 1**: the patch is committed on the base (the image's untracked
   files ride in that base, so the diff is the patch alone) and checked out
   apart, and every reviewer reviews it through `reviewLocal`
   (`cloud-reviewer/lib/local-review.mjs`, #789): the pull-request path's
   prompt, stamp, quote gate and ladder, never a copy. A reviewer that fails
   (DeepSeek's 402, Kimi's 429) is recorded and blocks nothing; Sonnet's
   review not happening fails the task, as an evaluator failure.
5. **The verification**: a session apart (the arm's model and effort, read-only
   tools, its own config) reads each kept finding, each dropped critical
   claim and each stray critical tag (`findingsOf`, numbered as the car report
   numbers them) against the code. Its prompt is the conductor's: the
   `## 3. Triage` section of the `train-review` skill, word for word, then the
   findings; it answers `S1=real:<why>` per finding. A finding left with no
   verdict fails the task, as `reviewsHold` holds a car.
6. **The ladder** (`cloud-reviewer/lib/ladder.mjs`): `reviewsHold` over the
   rounds so far, at the default two rounds. A verified real P1 or P2 in
   round 1 sends the patch back to the developer: arm A's session again, its
   prompt the issue and the verified findings, then round 2 with Sonnet
   alone (Gemini, DeepSeek and Kimi review round 1 only). A round 2 that
   still holds (a verified real P1) is abstained: its fix would merge
   unreviewed, which a car may and a benchmark answer may not.
7. **The gate**: the recipe runs in the container on the final patch. A
   non-zero exit is abstained, with it; zero is a prediction.

**The output** is arm A's contract with `arm: "B"`: `B.r<k>.predictions.jsonl`
(`model_name_or_path` `rt-arm-b__<model>__<effort>`), `run.json`
(`rtb-run/1`, its `config` adding the reviewers, the rounds, the verification's
source and arguments and the gate), and per task, beside arm A's fields:

- `baseline` and `gate`: the recipe's command, exit code, seconds and output
  tail;
- `rounds`: per round its head commit, each reviewer's model, effort,
  methodology version, gate, failure, files read, "Known issues" lines, cost
  and seconds, the findings with their verdicts and notes, and `hold`, the
  ladder's reason or `null`;
- the steps, each with cost, tokens and seconds: `container`, `history`,
  `baseline`, `agent`, `patch`, `review:r<n>:<reviewer>`, `verify:r<n>`,
  `fix:r<n>` and its `patch`, `gate`, `cleanup`. A reviewer that reported no
  cost makes the task's cost unknown, never $0.

`B.r<k>/<instance>/r<n>/<reviewer>/` keeps each review's prompt, events and
answer, `r<n>/verify.jsonl` the verification's events, and
`<instance>.fix-r<n>.trajectory.jsonl` each fix session's.

A task's status is `predicted`, `abstained` (no recipe, a red baseline, the
developer left the tree unchanged, a fix took the change back, the last round
still blocks, the own tests fail) or `failed` (arm A's failures, Sonnet's
review not happening, a verification that failed or left a finding without a
verdict). **Abstentions are reported apart, never as failures**: they are the
factory declining to ship, which is what it does on a car.

**What no prompt carries:** the developer's, the fix's, the reviewers' and
the verifier's prompts hold the issue text, the patch and the findings; never
`hints_text`, the test patch, FAIL_TO_PASS or PASS_TO_PASS. The gate runs the
public recipe only. The test (`cloud-reviewer/test/rtb-arm-b.test.mjs`) runs a
stand-in `claude`, a stand-in `docker` and `reviewLocal` with a stand-in model
on a stand-in manifest: a clean pass, a fix after a verified P2, and every
abstention, with no model, image or network.

## The journal's table: `benchmark_runs` (#799)

A scored task goes into the journal beside the factory's own telemetry, with
the same stamps, and **stays out of every delivery figure**.

- **One row per task, run and arm**: the set (`set_name`), the task, the arm,
  the evaluator run id and its repetition, the model, the effort, the
  reviewers, the arm's status and reason (`predicted`, `abstained`, `failed`),
  the harness's verdict (`resolved`: `false` is an evaluated failure, `NULL`
  is not evaluated and `not_evaluated` says why), the regressions, and the
  task's cost, tokens and seconds as `run.json` sums them. The columns are
  `quality/schema/benchmark_runs.json`.
- **Written through the journal's one writer** (`append` in
  `quality/journal.mjs`), on either store. It stamps `repo` (NULL for the
  first deployment) and `rt_version`: the writing checkout's version, or the
  run's own when the writer passes `run.json`'s `versions.rt_version` as
  `version`. `methodology_version` is the row's, from `run.json`.
- **Writing again**: the same row written twice is one row; a task scored
  again is a new row at a later `recorded_at`, and the view reads the newest
  row of each task, run and arm.
- **`v_benchmark`** (and its SQLite twin): one row per repository, set, arm,
  run, model, effort and versions, with the tasks, those evaluated, resolved
  and not evaluated, the abstained and failed, `resolved_rate` (over every
  task of the run), the regressions, the cost (unknown when any task's is),
  the cost per task and per resolved task, tokens and seconds. A run of
  another repository with the same set, run and task ids stays its own row.
- **No other view reads `benchmark_runs`**: not Railgun, DORA, the cost per
  car, the reviewers' figures, the scorecard or `v_rt_versions`, and the
  dashboard has no source on `v_benchmark`
  (`cloud-reviewer/test/benchmark-journal.test.mjs` holds it).
- **Setting it up is the owner's step after the release**:
  `bash rational-trains/quality/setup.sh --tables`, then `--views`; on SQLite
  the journal makes the table and the view when it opens.

## Scoring a run (#791)

```
node quality/bench/evaluate.mjs --set rtb-1 --predictions <out>/A.r1.predictions.jsonl --run-id rtb-1-a-r1-<stamp> [--pilot RTB-1-PILOT] [--python python3] [--workers 4] [--timeout 1800]
```

One call scores one repetition of an arm: the predictions file and the
evaluator run id that `run.json` (beside the predictions) gives for it. A
repetition is scored whole: one that holds fewer task records than
`run.json` selected (a run cut short) is refused, so no rate counts part of
the set.

**A pilot is never averaged into the set** (#865): a run whose selected tasks
(`--tasks`) leave out any of the manifest's is refused as the set, and is
scored only with `--pilot <name>`, a set name of its own (not the set's),
which its rows carry as `set_name`; the set's RTB line never reads them.

- **The harness is SWE-rebench's own**, `SWE-rebench/SWE-bench-fork`, pinned
  to commit `e4907b7a90ea` (`HARNESS` in `evaluate.mjs`). Before it runs, pip's
  record of the installed `swebench` (`direct_url.json`) must name that
  commit; any other install is refused with the `pip install` line that
  fixes it, and nothing is written.
- **It gets the frozen tasks, nothing else**: `run.json`'s `set_sha256` must
  be the manifest's, and each predicted task's source row is read again and
  its hidden lists checked against the manifest's hashes. The rows go to the
  harness as a local dataset file (`eval/<run id>/dataset.json`), each with
  its image by digest (`image_name`), so the harness pulls what the set froze.
  A drifted or missing task is not sent: it is not evaluated, with the reason.
- **Resolved is the harness's own verdict**: every FAIL_TO_PASS test passes
  and every PASS_TO_PASS test still does. A PASS_TO_PASS failure is never
  resolved, even beside a report that says so, and its count is the row's
  `regressions`.
- **Not evaluated is never a failure**: an abstained or failed task (no
  patch), a task the harness wrote no report for (its own error; its log is
  `eval/<run id>/harness.log`) and a drifted task are `resolved` NULL with
  `not_evaluated` saying why. An evaluated failure is `false`.
- **Every task of the repetition gets a row** in `benchmark_runs`, through the
  journal's one writer, stamped with `run.json`'s `rt_version`, with the
  arm's status and reason, the model, effort, reviewers, methodology version,
  cost, tokens and seconds. Scoring again writes new rows; the view reads the
  newest.

To run it (the train's manual tail, never a car's test): Docker and the pinned
harness (`pip install "git+https://github.com/SWE-rebench/SWE-bench-fork@e4907b7a90eafaa1f0a6428fd04fe31cdd8b4284"`).
The test (`cloud-reviewer/test/rtb-scoring.test.mjs`) runs a stand-in harness
on a stand-in set into the SQLite journal: no Docker, no network.

## Reading it: the RTB line

```
node quality/bench/report.mjs [--set RTB-1]
```

prints the latest measurement (one set on one RT version, model and effort,
every arm's runs) from `v_benchmark`, and the one before it. An example, its
figures made up (the stand-in data of `cloud-reviewer/test/rtb-scoring.test.mjs`):

```
RTB-1 on RT 0.7.21 with claude-opus-5-5 (high): A 37.5% ±17.7 (2 runs), B 75.0% ±0.0 (2 runs) (B−A +37.5 pp); regressions A 1, B 0; abstained A 0, B 2; $ per resolved task A 2.67, B 4.00
previous: RTB-1 on RT 0.7.20 with claude-opus-5-5 (high): A 25.0% (1 run); regressions A 0; abstained A 0; $ per resolved task A unknown
```

Each arm's rate is the mean of its runs' resolved rates, with the sample
standard deviation over the runs, as SWE-rebench publishes its own; B−A is
in percentage points. The cost per resolved task is unknown when any task's
cost is. With no run in the journal it prints `no RTB run in the journal`.
The weekly report quotes the line, apart from every delivery figure.

## The smoke: the whole path with stand-ins (#792)

`cloud-reviewer/test/rtb-smoke.test.mjs` walks the path end to end in every
test run, at no cost: a 2-task stand-in set (`ci/test/fixtures/rtb/`, the
same shape as `rtb-1.json`) verified against its stand-in source, arm A,
arm B, the scoring, the rows in `benchmark_runs`, `v_benchmark`'s numbers and
the RTB line. Its stand-in `claude` fixes one task and leaves a P2 in the
other, which arm B's stand-in reviewer finds and the developer fixes: A
resolves 1 of 2, B 2 of 2. A third task whose P1 survives both rounds shows
an abstention reaching the line, with no harness run. Nothing in it calls a
model, Docker or the network; `fetch` itself throws there.

## The rules

- **No hints, no hidden tests.** An arm sees the issue text and the
  repository at its base commit; never `hints_text`, FAIL_TO_PASS or
  PASS_TO_PASS. The gate runs only the repository's own tests, by the recipe.
- **Nothing is published before the patent filing** (Discussion #757): runs
  stay private, and so do trajectories and write-ups, which disclose
  mechanisms.
- **Every full run is priced first**: a three-task pilot whose spend table the
  owner approves (#786), scored under `--pilot`, apart from the set.
