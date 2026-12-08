Planned for 2026-10-22. Train #1420's body as it stood before the 2026-10-22 inspection (#1422's fixture): the
head lines and the plan table, trimmed of the standing sections. The touches are the ones filled at 13:03 UTC,
the `depends on` cells the ones of 12:59 UTC, when nothing chained the cars that share `check-views.mjs`,
`docs/designs/cloud-reviewer.md` and `docs/designs/train-dispatcher.md`; #1029, #1007 and #935 had no
`**Developer effort:**` line on their issues yet (the generated column said `high (default)`).

Baseline at the forming: `origin/main` = `50eb554e`, **v0.5.26.0**.

**Kind:** standard

**Short name:** Honest Numbers. It is the train's group label on Train Guard (#605).

**Version:** 0.5.27. The number first, then a full stop.

**State:** draft. One word, which the tools keep (#705).

**Manual:** none for Owner.

## Goal

**The numbers the trains report must be true.**

## Before the start: the owner's go

- [ ] **Authority** as below.
- [ ] **Lanes: 2** (#615, #971), how many cars may be developed at the same time.

## The train, in order

| # | car | depends on | touches | developer effort | status |
|---|---|---|---|---|---|
| 1 | #1418: Semgrep times out in ~14% of cloud runs: its rules go unheld | — | `rational-trains/ci/static/run.mjs`, `semgrep.mjs`, `docs/designs/static-analysis*` | medium (issue) | ⏳ |
| 2 | #1029: The journal's cost_usd is ~30% low on every run (createTime vs startTime) | #1418 | `rational-trains/ci/cloud-test.sh`, `cloud-e2e.sh`, `cloud-sweep.sh`, `rational-trains/quality/backfill-test-runs.mjs`, `views/v_compute_costs.sql`, `check-views.mjs` | high (default) | ⏳ |
| 3 | #1007: A commit reviewed on two Gemini models is priced as the newest one | #1418 | `rational-trains/cloud-reviewer/car-report.mjs`, `lib/gemini-rates.mjs`, `rational-trains/quality/views/v_costs.sql`, `check-views.mjs` | high (default) | ⏳ |
| 4 | #935: Two late reviews each get unique credit for the same finding | #1418 | `rational-trains/quality/views/review_runs_facts.sql`, `v_reviewer_stats.sql`, `v_reviewer_daily.sql`, `setup.sh`, `check-views.mjs` | high (default) | ⏳ |
| 5 | #1380: Review read gate undercounts reads on large pure-move PRs | #1418 | `rational-trains/cloud-reviewer/claude-pr.mjs`, `lib/check-quotes.mjs`, `docs/designs/cloud-reviewer.md` | high (issue) | ⏳ |
| 6 | #1159: Reviewers file only silent failures as known issues (PR #1160) | #1418 | `rational-trains/cloud-reviewer/lib/prompt.mjs`, `.claude/skills/train-review/SKILL.md`, `docs/designs/cloud-reviewer.md`, `changelog.d/1159.md` | medium (issue) | ⏳ |
| 7 | #1419: train-marks reads "none expected" / "none left" as an open step | #1418 | `rational-trains/quality/project-fields.mjs`, `train-marks.mjs` | low (issue) | ⏳ |
| 8 | #1221: A weekly CTO report skill (PR #1222) | #1418 | `.claude/skills/train-weekly-report/`, `rational-trains/report/`, `rational-trains/lib/boundary.mjs`, `docs/internal/reports/weekly/`, `docs/designs/rational-trains-boundary.md`, `docs/README.md` | medium (issue) | ⏳ |
| 9 | #1215: train-watch follows a finished train: its last fallback picks the newest heartbeat file | — | `rational-trains/train/watch/train-watch`, its tests, `docs/designs/train-dispatcher.md` | medium (issue) | ⏳ |
| 10 | #1421: a push when a train arrives (🏁 … arrived · version live · cars) | — | `rational-trains/train/signal.mjs`, `arrival.mjs`, `docs/designs/train-dispatcher.md` | medium (issue) | ⏳ |

## What's new

<Written for the client by the conductor before the release, from what the train's cars changed that a reader can see.>

## Rules (CLAUDE.md, applied to this train)

- **Migrations:** none expected.
