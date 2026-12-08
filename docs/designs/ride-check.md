# The ride check: `train/ride-check.mjs`

> **Status:** built · **Issue:** #208

A train's ride read back, rung by rung, from what the installation itself
recorded (#208). It is the rehearsal's last step on its canary cart
([Setup wizard](setup-wizard.md#the-rehearsal-208)), and it is written once so
that a later rehearsal (0.7.14's model railway) reuses it for any train.

```
node rational-trains/train/ride-check.mjs --train <N> [--root <checkout>] [--wait <minutes>]
```

It only reads: the journal through `quality/journal.mjs` (the installation's
SQLite or BigQuery), GitHub through `gh`, `origin/main` through git (a `git
fetch` of `main` first) and this machine's telemetry outbox. `--root` names
another checkout: its own copy of the system reads its journal
(`quality/journal-sync.mjs` in it), and its settings name the repository, the
deployment and the release files. It prints one line per rung, ✅, ❌ or ⏳
(waiting), then each merged car's `car_key`, then one summary line. No value
of a setting is printed but the release files' names (`RT_VERSION_FILE`,
`RT_NOTES_CHANGELOG`); a read that fails prints its error's first line, which
may name the repository.

**Exit** 0 when every rung is ✅, 1 on any ❌, 2 while a rung waits and none is
❌, 64 on usage. With `--wait <minutes>` it reads everything again every 5
minutes until 0 or 1, or the deadline, which is exit 1 and a last line naming
the rungs still waiting. A journal or GitHub that cannot be read is ❌, never
a wait; under `--wait` it is read again at the next read, and is ❌ if it still
cannot be read at the deadline.

## The rungs

| rung | reads | ✅ when | ⏳ or ❌ |
|---|---|---|---|
| states | `trains` rows with `train_issue = N`, in `recorded_at` order | `draft`, `ready`, `running` and `arrived`, each reached first in that order, and no `forced` row after the first `ready` | ⏳ while the next state is still to come; ❌ out of order, `arrived` with a state skipped, or a forced move after `ready` |
| cars | #N's sub-issues (`gh api …/issues/N/sub_issues`, their numbers: the template links a train's cars so), and `cars_latest` with `train_issue = N` | each car has a row with `state = 'MERGED'` and a `merge_commit` | ⏳ per car not merged yet; ❌ a row whose `car_issue` is no sub-issue of #N |
| ride | `car_events_latest` of each car's merged PR: `pr_opened`, `tests_end`, `review_landed`, `round_recorded`, `merged` (the names of `STAGES`, `quality/reviews.mjs`) | every one there, in their order: the PR before its first review, the review before its round's record, a test run and the record before the merge | ⏳ a stage missing; ❌ out of order |
| tests | `test_runs_cars` of the PR | a run whose `verdict` is `PASSED` | ⏳ |
| reviews | `review_runs_latest`: the PR's rows with a `round`, and the rows with no `round` and `train_issue = N` | the gating reviewer's (`sonnet`) row with a gate that starts with `PASS`; at the close-out, one row per reviewer `RT_CLOSEOUT_REVIEWERS` names (`claude` by default) | ⏳ |
| release | the train's version as its `trains` rows record it (signal.mjs writes the `**Version:**` line with each move), `git show origin/main:<RT_VERSION_FILE>` and `origin/main:<RT_NOTES_CHANGELOG>` | the version file reads the train's version, and the changelog has a `## <version>` heading | ⏳; ❌ no row records a version, or the product names no version file. No journal row records a product's release, so git is read |
| close-out | `gh issue list` of `"Close-out: train #N"` titles (`closeOutTrain`, `train/render.mjs`) | the newest is closed | ⏳ not filed, or open |
| retrospective | #N's comments | one for which `isRetrospective` (`train/arrival.mjs`) holds | ⏳ |
| telemetry | `RT_TELEMETRY`; this machine's salt and outbox (`~/.config/rt-train/telemetry-<deployment>.salt`, `~/.rational-trains/telemetry/<deployment>/`) | for each merged car, its `car_key` (`carKey`, `quality/telemetry.mjs`, from the car's repository and issue) has a line with `"answer": 202`, or `409` (taken before: a re-send of a car the receiver has), in `receipts.jsonl`, the receiver's acknowledgment (#205); such a line wins over an older copy of the envelope in `rejected/` | ⏳ no salt yet (the export makes it, never this check), or no 202 or 409 yet (the tick exports and sends after the train's arrival, #605: this check never sends); ❌ the car's envelope in `rejected/` with no receipt; ⚪ telemetry off by choice (`RT_TELEMETRY` not `on`): neither ❌, ⏳ nor ❔, so the exit and the verdict leave the rung out and the `health` tool's `ride_check` signal carries no finding for it (#1419) |

**The ride's order is causal, not one line** (#208's reading of "in `ts`
order", taken at the build): a car's first cloud run is before its push, so
before its PR (`instructions/cloud-tests.md`), and the queue's run comes after
its review. A strict `pr_opened < tests_end < review_landed < round_recorded <
merged` would fail every ride; the check holds the first of each to the four
pairs above.

**No issue body is read** (#208's choice, against "the plan table" of its
issue): the cars are the train's sub-issues and the version is the journal's,
since the parse surface of issue bodies may only fall
(`cloud-reviewer/test/render-947.test.mjs`); #N's comments are read for the
retrospective, which a comment's body is not counted as.

**The `car_key`s are printed**, one per merged car, so that Omicron's operator
may find the canary's rows in `rt_telemetry.telemetry_cars`; that lookup is
done by hand, never by the check.

**One evaluator, two readers** (#1111). The rungs are `train/ride-rungs.mjs`'s,
pure: `evaluate(facts)` gives each rung's mark, name and text. This command
gathers the facts from `gh`, git and the outbox; the status server's
`ride_check` tool gathers the same from the journal (the same SQL,
`rideSql` and `ridePrSql`) and the snapshot, where the station's tick writes
what only the tracker holds: the sub-issues, the close-out's state, the
retrospective and the default branch's release (`train_inputs` `subs`,
`closeout_state`, `retrospective`, `release`, [Status source](status-source.md#what-the-station-ingests-for-it)),
and the telemetry status. A fact neither has read is ❔ with its reason, never
a guess: a merged car the telemetry status names no answer for (a train the
snapshot does not follow) is ❔, and ⏳ only a car it names as waiting (#1146);
this command reads every fact itself, so it never prints one.

Its tests are `cloud-reviewer/test/ride-check.test.mjs`: a two-car cart that
has arrived, in a real SQLite journal in memory, a stand-in `gh`, git and a
fixture outbox, every rung ✅; each rung with its one row, comment or receipt
taken away, ⏳ or ❌ with its line; every stage the check and the fixture use
is one of `STAGES`; and `--wait 1` on a train still running, exit 1 at its
deadline.
