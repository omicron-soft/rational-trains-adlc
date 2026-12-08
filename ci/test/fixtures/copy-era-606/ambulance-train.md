---
name: Ambulance train
about: The control document of an Ambulance train (🚑💉) - step 0 collects the open P3s and retrospectives into the owner's decision list; then the audits and the fixes
title: "Autopilot train: 🚑💉 Ambulance #<n> 0.5.<x> (<cars>)"
labels: P2
---

<!--
The control document of an Ambulance train (#661, #687): the train that pays
down what the earlier trains left open, every few trains. It is
autopilot-train.md with the Ambulance's parts: the Kind line, step 0 (the
decision list), the go box for it, the audits and the scorecard. Every other
section is autopilot-train.md's, as it is there: change it there first, then
here (rational-trains/cloud-reviewer/test/ambulance.test.mjs fails when the standing
sections differ). docs/designs/ambulance-train.md has the rules and why.

File it like any train: in the train's milestone, with a priority label, on
the Roadmap board with a Status (rational-trains/instructions/roadmap.md). Its cars are this
issue's SUB-ISSUES, which apply links.

`gh issue create` bypasses this template: paste this body yourself.

The sections "Models", "Authority", "The gate before every car" and "The
mobile sweep before close-out" are the owner's standing rules (2026-10-12,
2026-10-04, 2026-10-05, 2026-10-06). They go into every train AS WRITTEN; the owner
should never have to repeat them. Change them only on his word, in
autopilot-train.md first.
-->

**The control document for the autopilot session of <YYYY-MM-DD>.** A session that starts or resumes this train reads **this issue first**, then the instruction files its Rules section names (`CLAUDE.md` does not load them, #1443), then the body of the car's own issue. Nothing else is needed to know what to do and how.

This issue is also the run's memory. Each car leaves a comment here when it starts and when it lands. A session that resumes after a crash, a limit cut or the morning then reads exactly where the train stopped.

Baseline: `origin/main` = `<sha>`, **v<its VERSION>**. Open PRs: <none, or which>. Other sessions' worktrees: <none, or which; they are not touched>.

**Kind:** ambulance

The Kind line is the word alone, nothing after it (#705, #1069: `signal.mjs --set-state` refuses any other line at the forming, and nothing forms on a default). It is what the dispatcher's signal reads: an Ambulance (🚑💉) may start past a red standard train (guard A2), never right after another Ambulance without the owner's box below, and never with an empty decision list. Train Guard's label starts with 🚑💉 (#687).

<!-- Optional (#989): this train's models, the owner's decision for THIS train. The model is never chosen
per car: the dispatcher forces one model on every subagent of a conductor. Either line goes under
the Kind line, outside this comment, on a line of its own with the value alone on it:

**Developer model:** claude-opus-5-5
**Conductor model:** claude-opus-5-5

The dispatcher starts the conductor with them (`--model`, `CLAUDE_CODE_SUBAGENT_MODEL`) in place of
its configuration (dispatch.env, then ROLES), and its start comment names the line. A value that is
not a model name the CLI takes starts nothing: it is said once on this issue, never replaced by a
default. docs/designs/train-lanes.md §7 has the rule. -->

**Short name:** Ambulance #<n>. It is the train's group label on Train Guard (#605), so the owner gives it when he forms the train; without one, the title is cut to 20 characters.

**Version:** <0.5.x>. **The number first, then a full stop**, and anything else after it (#829): Train Guard's label, the dispatcher's signal and `train-release.mjs` read the number this line opens with, and a train past `draft` whose line gives none is warned about (#806 and #807 once lost their label's version to a comma). The number is the train's one release, `node rational-trains/train/versions.mjs next --train` without its last `.0`. The train branch is `train/<this version>`, and Train Guard's label shows it (#605).

**State:** draft. One word, which the tools keep (#705): `draft` (planned, never taken), `ready` (formed, the cars linked, the owner's go ticked), `running`, `arrived` (released, the close-out passed, the retrospective posted) or `closed`. The board's "Train state" mirrors it, and `node rational-trains/train/signal.mjs --set-state <this issue> <state>` moves both. The dispatcher starts only a `ready` train, on a green signal; `running` becomes `arrived` by itself once the release is Done and the retrospective is posted.

**Manual:** decided at step 0, from the owner's decisions: what he does by hand for this train, and when ("before the start, …", "after the release, …"), or `none`. Never a PostHog step: PostHog work is the sessions' (#786). A car makes its own flag and its events' tiles; anything else (a rollout, a removal, a tile to delete) the conductor does at the close-out, on the owner's word where one waits on a decision. Until it says `none`, and while it is open, Train Guard's label ends with `· 🫵⛏️ ·` (#715), as it does while a manual car of this train is open, a migration file it added is not applied on production, or an Supabase function it changed has not been deployed there since. When the owner has done it all, start the line with `done` (`**Manual:** done: …`, the rest kept as the record) and run `node rational-trains/quality/train-marks.mjs --train <this issue> --post`: the mark goes. **Once the train is recorded in the journal** (`signal.mjs --set-state <this issue> draft` records it, #945), this line is prose and the mark reads the journal's rows instead (#947): record each step with `node rational-trains/train/manual-step.mjs --train <this issue> --add "<the step>"`, close it with `--done <step>` (or `--drop <step> --why "…"`), or the owner ticks its box on the close-out's step 7, where the tools render it. A line that names steps the journal does not have is a `!!` line in `train-marks.mjs`, and the mark shows only once the train has arrived (#937).

**What makes this issue a vehicle the dispatcher can see** (#1071): its board "Train state", the one key a tick finds a vehicle by. `signal.mjs --set-state <this issue> draft` sets it at the forming, with the line (and `ready` once the owner's go is ticked), and puts this issue on the board first when it is not there: form it that way, never by editing the State line alone. The title is only the fallback a tick reads to say, loudly, a `ready` vehicle the key missed: keep it `Autopilot train: …` for every kind, with `cart` or `ambulance` in the Kind line, never in the title's second word.

## Goal

Pay down what the earlier trains left open (#661): the open P3s of their known-issues issues, what their retrospectives carried over, and what the audits find. Ordinary cars may not make the code-health numbers worse; this train makes them better, and adds nothing new.

<What the owner wants from this one, in his words where there are any.>

## Step 0: collect, then the owner's decisions (before the go)

1. **Collect.** From a worktree of `origin/main`: `node rational-trains/train/ambulance.mjs collect --train <this issue>` prints the decision list (a dry run); with `--post` it is one comment on this issue, edited in place (more than one past GitHub's size limit). It gathers, in this order:
   - **every open `blocks-trains` issue, first:** each one is decided here, one by one: fixed in this train, or **keep red** with the owner's reason (#705's guard 4);
   - every open item of the known-issues issues (`Known issues from train #N (P3)`, the older `Train #N known issues (P3)`, the sweeps' `Mobile sweep for train #N … P3 findings`);
   - the **Carry over** of every retrospective since the last Ambulance (`^## Retrospective`, #662);
   - the open lines of this Ambulance's `Shrink candidates for train #<this issue> (P3)` (step 2).
2. **Shrink** (#2160), beside the collect: `/deslop-shared-libs` starts from `node rational-trains/quality/coupling.mjs` (the paths three or more trains touched, #2036, and the pairs changed together, #2042). Each candidate that names the decision it would centralise becomes one `- [ ]` line, with its files, of an issue titled `Shrink candidates for train #<this issue> (P3)` (P3, its side label, on the board); a candidate that names no decision is left out. Collect reads it beside the known-issues issues, so the owner decides each line in the same list.
   - **One comment-cleanup area per Ambulance:** one folder of the tree, the conductor's pick by its comment share (`docs/designs/static-analysis/eslint.md`, "The comment share"), is its own car: its comments brought to `AGENTS.md`'s comment rule and nothing else, proved by `node rational-trains/ci/static/comment-only.mjs --base origin/train/<Version>` (exit 0).
3. **Collect again once the train before this one has arrived:** its retrospective is the last to come in. A re-run keeps every tick, reason and group.
4. **The owner decides**, in the list itself: one box per item, **fix** (words after `fix:` name a group that shares one car), **drop** (the reason after `drop:`), **backlog** (a P3 of its own). A box under a section's heading decides every item of it with none ticked of its own. An item left unticked waits for the next Ambulance.
5. **Apply.** `node rational-trains/train/ambulance.mjs apply --train <this issue> --dry-run`, then without `--dry-run`: each fix becomes a car (a sub-issue of this issue, P3, Todo), a drop is closed with the owner's reason, a backlog item becomes a P3 issue of its own; each known-issues line it decided is ticked off with where it went, and an issue left with no open line is closed. It refuses to do anything while a `blocks-trains` item is undecided, and marks each item **applied** in the list, so a second run never repeats one.
6. **The scorecard before** (section below), then the plan table from the cars, the lane plan, `State: ready` and the owner's go.

## Before the start: the owner's go

- [ ] **The decision list is decided and applied** (step 0): every `blocks-trains` item, and the rest as far as the owner wants.
- [ ] **Authority** as below.
- [ ] **Models** as below (#832): the conductor writes no car's code, each car's developer is a subagent, by the roles the dispatcher's start comment names (#1264: never typed here).
- [ ] **Resources this train creates**, if any (GCP, Cloudflare, secrets, IAM roles), listed one by one: <none, or the list>.
- [ ] **Lanes: <3 by default, 1 or 2 for a train whose cars share most of their files>** (#615, #971, #1775), how many cars may be developed at the same time, each by its own developer subagent (Models). **Three is the default** again since 2026-10-26 (#1775): two had been the default since the box overheated under three on 2026-10-14 (#964), and what made three safe since is the gate's load ceiling, each lane's test budget (`lane-budget.mjs`) and the tests running in the cloud; the reason is `docs/designs/train-lanes.md` §1. `1` runs the cars one after another, one developer at a time: it is not "no subagent", and the conductor never builds a car itself.
- [ ] **Closing a finished conductor** (#779): the dispatcher closes this train's tmux session (`🚅 #<this issue>`) only when the train is `arrived` or `closed` **and** the session is idle, and never one that is working.
- [ ] **The owner's resume habit** (`rational-trains/instructions/trains.md`, #779): to revive this train later for a hotfix, start a **fresh** session on this issue (`стартуй хотфикс по #<this issue>`) rather than resuming the old one. A fresh session starts at about 60k tokens instead of 400–690k, and reads what has shipped since from `origin/main` and the train issues. The SessionStart hook already reports how far the checkout is behind.
<!-- Optional (#685): a train only ADDS feature flags. Only when this train takes a flag out of
apps/web/src/flags/registry.js, or changes one's default, owner, train or name: one box per flag,
ticked by the owner, the flag's name before the "(". The flag guard (flagOwnership.test.js) fails any
removal or change without its ticked box. Delete both lines when the train removes and changes no
flag: an unticked box holds the go. A removal is also named in the retrospective's Surprises. -->
- [ ] **Flags removed:** <name> (<owner issue>)
- [ ] **Flags changed:** <name> (<owner issue>): <what changes>
- [ ] <Any other decision the train needs, one per box, with the recommended option.>
<!-- Only when the last train to run was an Ambulance (the signal's guard A2): tick it to run another one
straight after. Otherwise leave it as it is: the signal reads it as "no", and it does not hold the go. -->
- [ ] Ambulance after Ambulance: yes

## Models (standing rule, #832)

The roles are written once, in the tools: `ROLES` in `rational-trains/train/settings.mjs` (`dispatch.mjs` exports it), each changed by its `DISPATCH_*` variable in `~/.config/rt-train/dispatch.env` (`ROLE_ENV`), and over both this issue's optional `**Conductor model:**` and `**Developer model:**` lines (#989). A train's issue only refers to them. **This section names no model and no effort level** (#1264): a typed value goes stale while the configuration moves on, as it did when this text said Sonnet 5.5 at high and the dispatcher started Opus 5.5 at medium, and a conductor reads this text. **The values this train runs on are in the dispatcher's start comment on this issue** ("By role: the conductor on … at … effort, its subagents on …, developers asked for …") **and in the conductor's start prompt** ("The roles (#832): …"), both written from the configuration at the start.

**The conductor runs on the conductor's model and effort** (`conductorModel`, `conductorEffort`). The dispatcher starts it so, with `--model` and `--effort` (`docs/designs/train-dispatcher.md`), and its session log reads that model with that `perTurnEffort`. A conductor started by hand (a resume) takes the same, as the start comment says them: `claude --model <conductorModel> --effort <conductorEffort>`, with `CLAUDE_CODE_SUBAGENT_MODEL=<subagentModel>` in its environment. **The conductor writes no car's code.** It plans, runs the gate, reviews, releases through the queue and keeps this issue.

**Every car's development is done by a subagent on the developers' model (`subagentModel`), at the developers' effort (`developerEffort`):**
- Start it with the Agent tool, `isolation: "worktree"`, the lane brief (`docs/designs/train-lanes.md` §5), and **`effort: "<level>"` passed on every such call**, the level the gate prints at the car's start. The dispatcher forces the model (`CLAUDE_CODE_SUBAGENT_MODEL`); **the effort is not forced**: a subagent that is not told inherits the conductor's (measured, #832). The brief carries **the sandbox rule** (#1534): the lane's first act, in its sandbox and with no `cd` to the primary checkout, is `git worktree add` of its car's worktree at an absolute path beside the primary checkout; no other mutating git command runs in the sandbox; a refused command is reported to the conductor, never retried in another shape and never put to the owner.
- **Unless the car's issue names another level:** its own `**Developer effort:**` line (#989) wins over this default, for that car. The gate prints the level at the car's start (`settings: the Agent call for #<car> passes effort: "…"`), and that is the one to pass. The model is never chosen per car: only per train, by this issue's optional `**Developer model:**` line.
- **`Lanes: 1` means one developer at a time**, not "no subagent": the next car starts when the previous one has merged and is live on the branch. A cart of small cars works the same way.
- The subagent takes its car to Ready for Deployment and stops; the conductor alone releases (Authority below).
- Every other subagent the conductor starts (a search, a read) runs on the developers' model too, which the dispatcher cannot tell apart: keep them few.

**The reviews** are as the Rules say (Sonnet 5.5 and Gemini round 1). **No per-car Codex.**

**A conductor never waits at a dialog.** Claude Code's own "Teach auto mode about your environment?" stopped #827's conductor until a person answered it. Its lasting answer, **Don't show again**, is the owner's one machine-wide setting, made once by hand; a session never makes it. The dispatcher says once when a conductor's pane has shown a question for 5 minutes, naming the line, and never answers it, except a permission prompt: that one it answers No, never Yes, by its one key and nothing typed after it (#1534, #1561).

**The retrospective reads them back** (the close-out's step 8): the model and the effort of the conductor and of each developer, from their session logs, and what each car's session cost at API prices. **Each developer's effort is read per car** from `v_cars` (#989): `developer_effort`, what its own session ran at, beside `set_developer_effort`, what its settings said; from its own session log only where the row has none.

## Authority (the owner, <date of the go>)

- **Full rights to release every car of this train through the release queue (`release-queue.mjs`), and the train through `train-release.mjs`.** The session merges and deploys each car itself.
- **No questions mid-run.** Anything outside the recorded rulings goes into the final report on this issue.
- **At any fork, take the recommended option.** Write the choice and the reason into the car's comment here, and keep going.
- **A full block stops the car, not the train.** A blocked action is never worked around. It is recorded here, the car stays where it is, and the train goes on to the next car that does not depend on it.
- **A refusal that states no reason is retried, never a stop** (#1569). A classifier refusal that states no reason (auto mode's bare `classifier:auto-mode`), of a step this Authority grants (the release, the queue, a merge, a gate), is retried as **the identical command** at every heartbeat or sooner, with one line here per attempt; after 3 failed attempts, one push to the owner (`rational-trains/train/notify.sh`), and the retries go on. Retrying the identical command is not working around a block. A refusal that states a reason ("Auto-Mode Bypass", "Interfere With Workloads") is a block, as above. **A variant or a wrapper of the command is never a retry.**
- **The conductor may start subagents for lanes** (#615), up to the number of lanes set above: one subagent per car (the Agent tool, `isolation: "worktree"`), which takes its car to Ready for Deployment and stops. This is the request that the usual rule, agents only when asked, waits for. A lane has this same authority, minus the merge: **the conductor alone releases**, through the queue. The procedure is `docs/designs/train-lanes.md`.
- **Resources: exactly those listed above.** Anything else is a block.
- **Not included, ever:**
  - applying a migration (CLAUDE.md: by hand only), and writing to the production database;
  - creating a secret;
  - changing machine-wide settings (gstack config, `~/.codex`, `~/.claude/settings.json`);
  - touching another session's worktree or branch.

## The gate before every car (standing rule)

Before a car starts, **and only then** (a car already running is never stopped by it), run the repo gate, `rational-trains/train/gate.sh --train <this issue> --car <the car's issue>` (#613). On GO it also moves the car to **In Progress** on the board, and this issue with its first car, and that moment starts the car's Dev Time:
- **Load:**
  - Too high means a 1-minute load above the core count, or a 5-minute load above three quarters of it.
  - Then the Chromium browsers are killed (the MCPs relaunch one on next use), and the load is read again.
  - **The ceiling** (#964, the owner's ruling of 2026-10-14 on #702: a real load ceiling, WAIT, not kill-Chromium and go on): a 1-minute or a 5-minute load still above three quarters of the cores is a **WAIT**, exit 2: the car does not start, and the gate runs again every 10 minutes. It said GO to a third lane at load 7.2 on 8 cores the night the box overheated and switched itself off. A running lane is never stopped by it.
- **The 5-hour usage window** (the figure `/usage` shows, read from the account's usage endpoint):
  - **10% or more left: go** (#611: a car with a fix round uses 6–8%).
  - **With lanes running, 10% + 5% for each lane already running** (#615): `--lanes-running <K>`. The lanes share one window. A running lane is never stopped by the gate.
  - **Under 10% left, or unreadable: do not start the car.** Wait, and re-run the gate **every 10 minutes**.
  - Start the car once the window has **reset**. Then keep going car after car, until the next time it is under 10% before a car.
  - Each pause and each resume is a one-line comment here, with the percentage and the reset time.
- **The weekly usage window** (#705, read from the same endpoint): **under 10% left, or unreadable, the gate says WAIT** too (`GATE_WEEKLY_RESERVE_PCT`, 10% by default; lanes do not raise it). It resets in days, not hours: the pause comment here gives the percentage and the reset time, and the train waits for it. **One train may skip it** (#738): only a train whose own head line says `**Weekly window:** ignored`, which is the owner's business decision, given in his go, for that one train (no session adds the line). The gate then says so in its output, and the 5-hour window above holds as ever.
- **The shared reading** (#839): the usage service rate-limits its readers (HTTP 429). The gate asks again after an HTTP error (the service's `Retry-After`, else 2 s; at most two retries), keeps its last good reading in `~/.gstack/usage-cache.json` and uses one under a minute old instead of asking (its line says `read N s ago`). When the retries fail, a reading at most 10 minutes old with at least 10 points above the reserve in both windows stands in (`from the cache, N min old`); otherwise WAIT (usage unreadable), as before.
- **The car's settings** (#989): the gate reads the car's own head lines and this issue's models (`rational-trains/train/settings.mjs`) and prints them in three `settings:` lines; the last one is the effort to pass on the car's Agent call, and all three go into the lane's brief. **A value the allowlist refuses is `GATE: STOP`, exit 3**: the car never starts on a default in its place; the line is fixed on its issue and the gate run again. A car whose `**Runs alone:**` says yes waits while a lane runs, and no car starts beside one In Progress.
- **How to poll it** (#839): to wait for GO, run the gate and read its line `GATE: GO`. **Never the exit status of a pipe:** `gate.sh --check | tail -1` exits 0 at a WAIT, as any pipe does without `pipefail` (the gate's own status, 2 at WAIT and 0 at GO, `--check` too, holds only when it is the last command). After a WAIT on an unreadable window, wait **at least 5 minutes** before the next read.
- **The lane's lease** (#946): last, before it prints `GATE: GO`, the gate takes the lease of the car's lane, `--lane <k>` (the lane the heartbeat names for the car; `1` without it), in Cloud Storage with a create-if-absent write. Of two gates for one lane at the same moment exactly one says GO; the other WAITs and names the car that holds it and when its lease runs out: start the car in a free lane, or wait. Every heartbeat renews the train's leases and releases a Done car's, and the car's end releases its own; a conductor that dies frees its lanes 60 minutes after its last beat, with no one's help. **Who holds a lane:** `node rational-trains/train/lease.mjs show`. **Breaking one by hand**, only if it must be: `node rational-trains/train/lease.mjs break --lane <k> --generation <what show printed>`. A store that cannot be read is a WAIT. Every gate run, `--check` included, is one `gate_runs` row, written after the verdict and never changing it (`docs/designs/train-dispatcher.md`, "The lane lease" and "The gate's record").
- **How to wait for anything else** (#839; #836's conductor sat 27 minutes on a loop that waited for itself): wait on a **PID** (`wait <pid>`, or `until ! kill -0 <pid>; do sleep 20; done`), a **build id** (the cloud build a script printed), or **the line a script prints** (its report link, `PASS`, `GATE: GO`). **Never `pgrep -f` or `pkill -f` with a pattern that is in the same command:** they match every full command line, the loop's own shell included, so the loop finds itself and never ends, and `pkill -f` kills its own shell. If a pattern is the only way, a character class does not match its own command line: `pgrep -f '[c]i/cloud-sweep.sh'`. The dispatcher says once, on this issue, when a conductor's pane has been silent for 20 minutes on a wait loop, and the #799 nudge may wake it; neither ever kills the loop.

## The mobile sweep before close-out (standing rule)

The session **does not close until the mobile sweep of two phones has run** (the owner, 2026-10-06). It runs after the last car has merged and before the close-out issue is worked.

- **In the cloud** (#612, `docs/designs/mobile-sweep.md`): `rational-trains/ci/cloud-sweep.sh --pages <the pages the train touched> close-out`, from a fresh worktree of the train's end state (`origin/main`, or the train branch: `--url` its preview).
  - **Profiles:** **iPhone 15** (WebKit) at 393 and at 360 wide; **Galaxy Z Fold 7**, the inner and the outer screen; and **the unfold** as a live resize from outer to inner, which must keep the page's route, tab and scroll position and must not reload. The Fold 7 is a device the owner owns and the app must support it.
  - **Pages:** Dashboard, Holdings Overview, Dividends, Holdings and My Ratio, plus the pages the train touched.
  - **Accounts:** `test@` and `testadmin@`, and `dev@` for the pages that need rows, **read-only**; from the `ci-qa-accounts` secret, **dev only**. The script refuses any target that is not its own build or a `acme-app` preview.
  - **Checks:** that every page renders, horizontal overflow, 44px tap targets **hit-tested** with `elementFromPoint`, console errors and warnings, a screenshot of each.
  - It prints the P1 and P2 findings and a one-page report link, and records the run in the journal's `sweep_runs`.
- **Local, only as the fallback** when the cloud is unreachable: `playwright-webkit` (iPhone 15) and `playwright-chromium` (Galaxy Z Fold 7, `browser_resize` for the unfold), against `pnpm --filter @acme/app dev --port N --strictPort` from a fresh worktree (without `--`, never 3000 or another session's port), same pages, accounts and checks.
- **Findings, by severity** (working definition: **P1** a page or action is broken or unreachable on a profile, **P2** a clear visible defect with a way round, **P3** polish):
  - **P1 and P2: offer to fix them straight away**, before closing. A fix is its own PR, and the sweep runs again over it.
  - **P3: never fixed inline.** File **one** separate issue for the whole batch (the first sweep, #532, is the model), with the commit it looked at and how sure each finding is.
  - **Open the screenshots of every touched surface** in the report, per role: a check that passes can still show a layout gap (#546).
- **What it cannot show:** iOS-only behaviour (the two-tap problem, safe-area insets, the installed PWA, the keyboard) and real touch. Those stay with the phone and **Show diagnostics** (`docs/designs/ios-standard.md`). The sweep adds to that, it does not replace it.
- **Result:** one comment on this issue (profiles, pages, findings by severity, the report link, what was offered or filed), repeated in the close-out issue.

## The audits

Run over the codebase on the train branch, at the start (after step 0, before the first car), each from its gstack skill where gstack is installed (a person's optional tool, rt#110; without it the audit's line here says `not run: no gstack`):

- `/health`: types, lint, tests and dead code, as a baseline;
- `/cso`: a security audit;
- `/test-audit`: weak and duplicate tests, and the test-only code they keep alive;
- `/simplify` and `/deslop-shared-libs`: duplication, and shared code worth extracting. `/deslop-shared-libs` has already run in step 0's Shrink, and its candidates are in the owner's list: here it looks only at what the list did not take.

**They finish before the first car starts** (#964): every audit has ended and its summary is posted here before the gate is run for car 1, never beside a lane to save the wait. On train #702 two of them overlapped the first wave, one re-running every Vitest directory, and with three lanes' tests beside them the box overheated and switched itself off.

Their findings are triaged like the reviewers' (#529, #600): **each verified against the code**, the real **P1 and P2 fixed in this train as cars**, the P3 into this train's known-issues issue, for the next Ambulance. Also check the measurements themselves (#661): for instance, whether the coverage report counts the files no test loads. Paste each audit's summary here, one comment each.

## The scorecard, before and after

The quality scorecard (#663), **once it exists**: its figures on the train branch before the first car, and again at the close-out, both on this issue. The Ambulance only ever pays debt down: a figure that got worse is named in the retrospective. Until #663 exists, say so here.

## The train, in order

**The cars come from step 0:** each "fix" item of the decision list is a car, or a group's car, linked here by `apply`; the audits' verified P1 and P2 are cars too. With no open car the signal keeps this train red (guard A3: an empty decision list does not start).

One worktree, one PR and one release per car. **With lanes** (#615, `docs/designs/train-lanes.md`), a car starts when every car in its **depends on** is **Done** (never from a predecessor's branch) **and** its **touches** overlap no car In Progress or Ready for Deployment. The release files (`VERSION`, the two notes, `package.json`, `changelog.generated.json`) never count as touches: the queue resolves them. The conductor fills both columns before the first car, posts the lane plan here, and keeps the heartbeat (`node rational-trains/train/heartbeat.mjs --train <this issue> --lane <k>=<car> --train-lanes <Lanes> --post`, which also reports the load, #964; at the first beat, `--order <car>,<car>,...` when the cars run in an order other than this table's, so the status comment numbers them as they run, #984) at least every 15–20 minutes, woken by a `Monitor` timer every 14 minutes and re-armed when it expires, until the train reads `arrived`, the close-out's fix cars included (#1340 ran 31 minutes without a beat), with a beat right after every merge, the last car's too (#1569: on #1544 the watchdog paged about a car that had merged) (`CronCreate` never fires in a conductor session: §7 of `docs/designs/train-lanes.md`). Each lane's brief carries its test budget, `node rational-trains/train/lane-budget.mjs --lanes <Lanes>` (§3 and §5 of `docs/designs/train-lanes.md`). **Without lanes**, a car starts only after the previous one has merged and is live. **The cars are this issue's sub-issues**: link each one when the train is formed (`gh api -X POST repos/{owner}/{repo}/issues/<train>/sub_issues -F sub_issue_id=<the car issue's id>`). The train's live status is one comment on this issue, kept by `node rational-trains/quality/train-status.mjs --train <this issue> --post`, and every car report refreshes it (#489). The table below is the plan; the status comment is the live state.

**Train Guard** (the Projects board's view) follows the train from its start (#569). Once the cars are linked, run `node rational-trains/quality/train-board.mjs --train <this issue> --post`: every car gets its `Train`, and a `Car #` in this table's order. When each car starts, the gate runs it again with `--start <the car's issue>`. **The statuses then move by themselves** (#613, #605): In Progress at the gate, **Ready for Deployment** when the car report finds the tests green and the last review round blocking nothing, **Done** when the car is merged into the train branch and `preview-verify.mjs` sees its preview serve the merge. **This issue** goes Ready for Deployment when `train-release.mjs` opens the release (every car Done, the close-out passed), and **Done** when `prod-verify.mjs` sees production serve it; a manual migration task may stay in Todo. Each move is timed, for Dev Time and Release Time (the train's: Ready to Done). **A manual car** (no PR) also starts at the gate and runs in its own worktree, and its last step is `node rational-trains/quality/project-fields.mjs --car <its issue> --post`. Keep the table's order and its `| N | #issue` rows: they are what `Car #` is read from.

| # | car | depends on | touches | developer effort | status |
|---|---|---|---|---|---|
| 1 | #<n>: <title> | — | <areas and files> | <generated from the car's own line: settings.mjs --table> | ⏳ |
| — | **cut line** (optional): the cars above it are the train's goal | | | | |

**The `developer effort` column** (#839; the owner, 2026-10-12: "the level can be changed for each task; when planning, state the level you recommend") **is generated from the car issues, never typed** (#989). The planner writes the recommended level on the **car's own issue**, a head line with the value alone on it, `**Developer effort:** xhigh` (`low` … `max`), and the reason on the lines below it (a small tooling car, money code, a migration); the car issue may also carry `**Review effort:**`, `**Reviewers:**` and `**Runs alone:**` (`docs/designs/train-lanes.md` §7). `node rational-trains/train/settings.mjs --train <this issue> --table --post` writes this column from them, and the gate writes it again at every car's start: `xhigh (issue)` from a car's line, `<level> (default)` without one. **The issue wins**, and the generator says where the table disagreed; a level typed here for a car whose issue has none moves to that issue's line. Without a line, the dispatcher's default (`ROLES.developerEffort`, changed by `DISPATCH_DEVELOPER_EFFORT`) is that `<level>`: the developers' effort the start comment names, never a value typed here. The model is not chosen per car: every developer runs on the train's model (forced). The retrospective reads each developer's effort from `v_cars`.

### The conductor's task list (standing rule, #828)

**The conductor's first act, before the gate or any car, is a task list in its own session**, kept true for the whole run, so that the owner sees where the train is in the tmux pane (`tmux -L rt-trains attach -t train-<this issue>`) without reading a comment.

- **The re-read at the start is the first line** (#1651): before the first gate, the conductor reads the diffs of each car the dispatcher's start comment lists under "What changed on main", against the car's issue, and resolves each ❌ of its make-up paragraph. A car whose scope, a number or a path moved gets one dated paragraph on its issue ("Re-read against `main` at the start commit: …") and its row in the table above; otherwise one line here, "re-read against the start commit: no change in scope". Then the `Baseline:` line is set to the start commit. It never stops the train (`rational-trains/instructions/trains.md`, "The re-read at the start").
- **The lines:** the re-read; then one per car in this table's order, with its issue number; then one per close-out stage, in the close-out template's order: mobile sweep (0), Codex over the train (1), the end-to-end flows (1b), triage (2), the train's one release (2b), migrations by hand (3), Supabase functions (4), the train report (6), the scorecard after, beside the one from before, and the retrospective (8). This template's Close-out section is the list to copy: where it and the autopilot template differ, it wins. About ten to twenty lines. No line for the steps inside a car: the car's own comment here carries those.
- **It moves at every change of state:** the car being worked is `in progress`; a car is `completed` when its preview check has passed and the board says Done; the close-out stages the same way.
- **A wait is a line too:** when the gate says WAIT, or a lane is stopped by a limit, the current line says so with the time (`#799 waits for the 5-hour window, back at 15:00 UTC`).
- **With lanes,** each lane's subagent has its own list, which the pane does not show: the conductor keeps one line per running lane (the car and its state from the heartbeat), updated when it reads the heartbeat.
- **The issue stays the run's memory.** The list is the view, not the record. A session that resumes starts with an empty list and rebuilds it from this issue, its status comment and the heartbeat. Nothing is decided from the list alone.

### Not in this train

- <The decision list's items left undecided or sent to the backlog: the list says which, and the next Ambulance collects what is still open.>

## What's new

<Written for the client by the conductor before the release, from what the train's cars changed that a reader can see: plain words, no tracker numbers, no file paths, no dates. A train that changed nothing a reader sees says so in one honest sentence. `train-release.mjs` puts this section into `release-notes.md` as the release's entry, and refuses while it is a placeholder.>

## Rules (rational-trains/instructions/, applied to this train)

- **The rules behind this section** are the system's instruction files, which `CLAUDE.md` does not load (#1443). The conductor reads them all before its first gate: `rational-trains/instructions/trains.md`, `rational-trains/instructions/reviews.md`, `rational-trains/instructions/release.md`, `rational-trains/instructions/roadmap.md`, `rational-trains/instructions/cloud-tests.md` and `rational-trains/instructions/migrations.md`, as `origin/main` has them (`git show origin/main:rational-trains/instructions/trains.md` and so on): the checkout a conductor starts in is stale on purpose. A lane's brief carries this section, and the lane reads `trains.md`, `reviews.md` and `cloud-tests.md` in its own worktree before its car.
- **Worktree per car:** `../acme-wt-<issue>` (the deployment's worktree prefix, #1644: `../<deployment>-wt-<issue>` where `RT_DEPLOYMENT` names one, or the car's session cost is lost), branch `feat/<issue>-<slug>` (or `fix/` for a bug), **from `origin/train/<Version>`**, the train branch (#605; a car cut from `main` would carry a hotfix's release files the branch has not merged yet, and the queue refuses it), then `pnpm install` and copy `apps/web/.env`. Beside it, `rational-trains.env` (#944: the project, dataset and repository the tools run under) needs no copy: a worktree with none of its own reads the primary checkout's, and without either every tool stops with one message naming the file to create. Never touch the primary checkout.
- **Tests only in the cloud** before a push: `rational-trains/ci/cloud-test.sh`, which records its own run. Single files may run locally between fixes.
- **Review of every car** (the `train-review` skill):
  - **Sonnet 5.5** runs locally (`claude-pr.mjs`, high effort, or `--effort xhigh` on money or data) and its triaged verdict gates the merge.
  - **Gemini** runs in the cloud, in round 1 only (#774: rounds 2 and 3 are Sonnet's alone), and does not block.
  - **No per-car Codex.** Every finding is verified against the code before it counts.
  - Post the car report (`car-report.mjs --post`). It also writes the car's reviews and findings to the journal, the BigQuery dataset named in `rational-trains.env` (#488). A review of an earlier commit of the PR is kept as that commit's round by itself (#621), so nothing has to be recorded before a fix is pushed.
  - **Rounds follow the ladder** (#600). The same table is in `rational-trains/instructions/reviews.md` and the `train-review` skill:

    | round | who reviews | when it runs | what blocks the merge | everything else |
    |---|---|---|---|---|
    | **1** | Sonnet and Gemini | always | verified real **P1 and P2**: fix them | P3 and "Known issues" lines: verify against the code, then into the train's ONE known-issues issue if they fail silently (#1159) |
    | **2, the last by default** | Sonnet alone | only after round 1's fixes | verified real **new P1**: fix it; a car with `**Review rounds:** 3` fixes a new P2 too. None found: **green light** | P2 of a two-round car: verify, then append to the known-issues issue; P3 as round 1 |
    | **3**, only with `**Review rounds:** 3` | Sonnet alone | only if round 2 found and fixed a P1 or P2, and the car's issue says `**Review rounds:** 3` with its reason (#1776) | verified real **P1 only** | **P2: verify, then append to the known-issues issue; P3 as round 1** |
    | 4 | — | **never** | — | — |

    - "New" means not reported in an earlier round: something missed earlier, or a regression the fixes caused.
    - A stale review is not a reason for a round on its own. Only the ladder starts a round.
    - Gemini reviews round 1 only (#774). Rounds 2 and 3 start no Gemini run, and the car report reads "not run (round 1 only)" there: never a missing review, and never a reason to run a model again.
    - Two rounds by default (#1776). A car takes a third only with a `**Review rounds:** 3` line on its issue and the reason under it, as money code may; without it the review tools refuse round 3.

  - Verified known issues go into the train's ONE known-issues issue with `node rational-trains/cloud-reviewer/known-issue.mjs --train <this issue> --pr <PR> --id <id>`. It files only what the triage marked `real`.
- **The train branch** (#605): at the start the conductor creates `train/<Version>` from the commit the dispatcher's start comment names (`origin/main` as fetched at the start, which the plan was checked against, #1070; a conductor started by hand: `origin/main` as it fetches it) and pushes it. Every car branches from it and its PR **targets it**. A hotfix released to `main` during the train (a manual `0.5.x.y`) is merged into the branch (`git merge origin/main`, pushed).
- **A car carries no version and no release notes:** its note is `changelog.d/<its issue>.md`, a few flat bullets in `CHANGELOG.md`'s house style; a system car's (label `rational-trains`) is `rational-trains/changelog.d/<its issue>.md`, its first line `**Change:** breaking`, `feature` or `fix` (#1747). Each lane brief names its car's folder. The client's words are this issue's **What's new** section, not the car's.
- **The car's release goes through the queue** (#614) into the train branch: once the car is Ready for Deployment, `node rational-trains/train/release-queue.mjs --pr <PR> --train <this issue> --target train/<Version>` from its worktree. Under a machine-wide lock, one car at a time, it refuses a car that carries a version, brings no fragment, or brings it in the other side's folder or without its kind, brings the branch in (a merge, never a rebase), runs the cloud tests on that tree and merges. It prints no announcement for a car (#779): only a release into `main` prints one, and the session sends that to every live peer. A failure at any step leaves the car at Ready for Deployment and says why here. **The car's end** is the preview check it runs: `rational-trains/train/preview-verify.mjs` waits for the branch's Cloudflare preview **at the merge commit** (dev Supabase), loads it, then records it in the car's ride, sets the car **Done**, posts the **car summary** on the car's issue, fills the car's numbers on the **Projects board** (#560), refreshes this train's status comment and the **Quality history** issue. Only after that is the worktree removed (#555).
- **The train's one release**, after the close-out has passed on the branch: from a worktree of the branch, `node rational-trains/train/train-release.mjs --train <this issue>` (one version, one CHANGELOG entry from the fragments, the What's new section above; the train issue to **Ready for Deployment**), then `node rational-trains/train/release-queue.mjs --pr <the release PR> --train <this issue>` into `main`, whose `prod-verify` sets this issue **Done** when production serves it.
  - Size the pass to the risk (the table in `rational-trains/instructions/reviews.md`).
  - **P1 and P2 only** (#529). A car fixes those (in round 3, a P1 only: the ladder above). Anything smaller is a known issue only if it fails silently (#1159): it goes into ONE known-issues issue (P3), never into another round or another car. The train stops once no P1 or P2 is open.
- **Data:**
  - `dev@acme.example` is read-only.
  - Writes happen only on dev, and only to test readers' own rows.
  - No production writes.
- **Migrations:**
  - <none expected, or which>.
  - A car that needs one writes the file, **never applies it**, and says so in its PR. It merges only if the app works without it.
- **iOS standard** for every UI change (`docs/designs/ios-standard.md`), checked at 390×844 and 360 wide.
- **Text policy:** `blockedWords` and `closedUniverse` stay green. A new user-facing issue carries the three §8 checkboxes.
- **Versions:** the train's is its `Version` line, taken once by `train-release.mjs`. A manual release during the train takes the next `y` (`versions.mjs next --manual`). `faqContent.test.js` forbids a gap in either line.
- **Two release notes, once:** the fragments make the CHANGELOG entry, and this issue's What's new section the client's.
- **Docs:** each car updates its pages, linked from `docs/README.md`.

## Close-out

When the last car is Done on the train branch, file the close-out from `.github/ISSUE_TEMPLATE/train-close-out.md`. **It runs on the train branch, before production:** a gate, no longer a check afterwards (#605). A train with lanes runs a heartbeat right after the last car's merge (every car Done, so the watchdog has nothing to say), keeps its timer armed through the close-out (#1569), and removes `~/.gstack/heartbeat-<this issue>.json` and `lanes-<this issue>.json` once this issue reads `arrived`. The close-out covers:
- the mobile sweep above, on the branch's preview (`rational-trains/ci/cloud-sweep.sh --url <its preview>`);
- Codex over the whole train (`origin/main..train/<Version>`);
- the end-to-end reader flows, beside Codex, on the branch's preview (`rational-trains/ci/cloud-e2e.sh --url <its preview> close-out`, #667): a failed flow blocks the release;
- the triage, its fixes merged into the branch as cars;
- **the train's one release** (`train-release.mjs`, then the queue into `main`);
- migrations by hand, after it (option B: a feature that needs one is live behind its flag and turns itself on once its table exists);
- Supabase functions;
- the train report;
- the scorecard after, beside the one from before (section above);
- **the retrospective, last** (#662, the template's step 8): one comment on **this issue** whose first line starts `## Retrospective`, in full `## Retrospective: train #<this issue> (<short name>, <Version>.0)`, then **Went well**, **Went badly**, **Surprises** and **Carry over**, a few bullets each, facts with links, no blame. **No `arrived` without it:** the dispatcher's signal (#705) and the Ambulance (#687) match that heading, so it stays as written. Its **Carry over** names what this Ambulance leaves, and the next Ambulance collects it. **Right after posting it, kick the dispatcher** (#1013): `../rt-dispatcher/rational-trains/train/dispatch.sh --kick <this issue>`, from the primary checkout, so this train arrives and the next one starts within a minute instead of at the next 20-minute tick.

**While the sweep, the flows or Codex run, wait on their PID, their build id or the line they print, never on `pgrep -f` with a pattern from the same command** (the gate section above, #839): #836's close-out waited 27 minutes on a loop that found its own shell.

The owner's own steps are listed there.

**The conductor ends with its train** (#779). The retrospective is the conductor's last act: after it this issue reads `arrived` and the session writes nothing more. The dispatcher closes its tmux session (`🚅 #<this issue>`) at a tick, once the session has been idle for 15 minutes; a session that is still writing is never closed. Its transcript stays. To pick this train up again, start a fresh session on this issue (the resume habit above).
