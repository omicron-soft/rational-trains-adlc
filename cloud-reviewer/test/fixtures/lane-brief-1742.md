## The train's rules (train issue #1742, https://github.com/example-owner/example-repo/issues/1742, pasted)

## Authority (the owner, 2026-10-28)

- **Full rights to `/ship` and `/land-and-deploy` for every car of this train.** The session merges and deploys each car itself.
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

## Rules (rational-trains/instructions/, applied to this train)

- **The rules behind this section** are the system's instruction files, which `CLAUDE.md` does not load (#1443). The conductor reads them all before its first gate: `rational-trains/instructions/trains.md`, `rational-trains/instructions/reviews.md`, `rational-trains/instructions/release.md`, `rational-trains/instructions/roadmap.md`, `rational-trains/instructions/cloud-tests.md` and `rational-trains/instructions/migrations.md`, as `origin/main` has them (`git show origin/main:rational-trains/instructions/trains.md` and so on): the checkout a conductor starts in is stale on purpose. A lane's brief carries this section, and the lane reads `trains.md`, `reviews.md` and `cloud-tests.md` in its own worktree before its car.
- **Worktree per car:** `../acme-wt-<issue>` (the deployment's worktree prefix, #1644: `../<deployment>-wt-<issue>` where `RT_DEPLOYMENT` names one, or the car's session cost is lost), branch `feat/<issue>-<slug>` (or `fix/` for a bug), **from `origin/train/<Version>`**, the train branch (#605; a car cut from `main` would carry a hotfix's release files the branch has not merged yet, and the queue refuses it), then `pnpm install` and copy `apps/web/.env`. Beside it, `rational-trains.env` (#944: the project, dataset and repository the tools run under) needs no copy: a worktree with none of its own reads the primary checkout's, and without either every tool stops with one message naming the file to create. Never touch the primary checkout.
- **Tests only in the cloud** before a push: `gstack-evidence run --label tests -- rational-trains/ci/cloud-test.sh`. Single files may run locally between fixes.
- **Review of every car** (the `train-review` skill):
  - **Sonnet 5.5** runs locally (`claude-pr.mjs`, high effort, or `--effort xhigh` on money or data) and its triaged verdict gates the merge.
  - **Gemini** runs in the cloud, in round 1 only (#774: rounds 2 and 3 are Sonnet's alone), and does not block.
  - **Codex reviews every car in round 1** (#1567), beside Sonnet, on the ChatGPT plan alone; it never holds the car. Every finding is verified against the code before it counts.
  - Post the car report (`car-report.mjs --post`). It also writes the car's reviews and findings to the journal, the BigQuery dataset named in `rational-trains.env` (#488). A review of an earlier commit of the PR is kept as that commit's round by itself (#621), so nothing has to be recorded before a fix is pushed.
  - **Rounds follow the ladder** (#600). The same table is in `rational-trains/instructions/reviews.md` and the `train-review` skill:

    | round | who reviews | when it runs | what blocks the merge | everything else |
    |---|---|---|---|---|
    | **1** | Sonnet and Gemini | always | verified real **P1 and P2**: fix them | P3 and "Known issues" lines: verify against the code, then into the train's ONE known-issues issue if they fail silently (#1159) |
    | **2** | Sonnet alone | only after round 1's fixes | verified real **new** P1 and P2: fix them. None found: **green light** | as round 1 |
    | **3, the last** | Sonnet alone | only if round 2 found and fixed a P1 or P2 | verified real **P1 only** | **P2: verify, then append to the known-issues issue; P3 as round 1** |
    | 4 | — | **never** | — | — |

    - "New" means not reported in an earlier round: something missed earlier, or a regression the fixes caused.
    - A stale review is not a reason for a round on its own. Only the ladder starts a round.
    - Gemini reviews round 1 only (#774). Rounds 2 and 3 start no Gemini run, and the car report reads "not run (round 1 only)" there: never a missing review, and never a reason to run a model again.

  - Verified known issues go into the train's ONE known-issues issue with `node rational-trains/cloud-reviewer/known-issue.mjs --train <this issue> --pr <PR> --id <id>`. It files only what the triage marked `real`.
- **The train branch** (#605): at the start the conductor creates `train/<Version>` from the commit the dispatcher's start comment names (`origin/main` as fetched at the start, which the plan was checked against, #1070; a conductor started by hand: `origin/main` as it fetches it) and pushes it. Every car branches from it and its PR **targets it**. A hotfix released to `main` during the train (a manual `0.5.x.y`) is merged into the branch (`git merge origin/main`, pushed).
- **A car carries no version and no release notes:** its note is `changelog.d/<its issue>.md`, a few flat bullets in `CHANGELOG.md`'s house style. The client's words are this issue's **What's new** section, not the car's.
- **The car's release goes through the queue** (#614) into the train branch: once the car is Ready for Deployment, `node rational-trains/train/release-queue.mjs --pr <PR> --train <this issue> --target train/<Version>` from its worktree. Under a machine-wide lock, one car at a time, it refuses a car that carries a version or brings no fragment, brings the branch in (a merge, never a rebase), runs the cloud tests on that tree and merges. It prints no announcement for a car (#779): only a release into `main` prints one, and the session sends that to every live peer. A failure at any step leaves the car at Ready for Deployment and says why here. **The car's end** is the preview check it runs: `rational-trains/train/preview-verify.mjs` waits for the branch's Cloudflare preview **at the merge commit** (dev Supabase), loads it, then records it in the car's ride, sets the car **Done**, posts the **car summary** on the car's issue, fills the car's numbers on the **Projects board** (#560), refreshes this train's status comment and the **Quality history** issue. Only after that is the worktree removed (#555).
- **The train's one release**, after the close-out has passed on the branch: from a worktree of the branch, `node rational-trains/train/train-release.mjs --train <this issue>` (one version, one CHANGELOG entry from the fragments, the What's new section above; the train issue to **Ready for Deployment**), then `node rational-trains/train/release-queue.mjs --pr <the release PR> --train <this issue>` into `main`, whose `prod-verify` sets this issue **Done** when production serves it.
  - Size the pass to the risk (the table in `rational-trains/instructions/reviews.md`).
  - **P1 and P2 only** (#529). A car fixes those (in round 3, a P1 only: the ladder above). Anything smaller is a known issue only if it fails silently (#1159): it goes into ONE known-issues issue (P3), never into another round or another car. The train stops once no P1 or P2 is open.
- **Data:**
  - `reader@example.com` is read-only.
  - Writes happen only on dev, and only to test readers' own rows.
  - No production writes.
- **Migrations:**
  - none expected.
  - A car that needs one writes the file, **never applies it**, and says so in its PR. It merges only if the app works without it.
- **iOS standard** for every UI change (`docs/designs/ios-standard.md`), checked at 390×844 and 360 wide.
- **Text policy:** `blockedWords` and `fixedList` stay green. A new user-facing issue carries the three §8 checkboxes.
- **Versions:** the train's is its `Version` line, taken once by `train-release.mjs`. A manual release during the train takes the next `y` (`versions.mjs next --manual`). `faqContent.test.js` forbids a gap in either line.
- **Two release notes, once:** the fragments make the CHANGELOG entry, and this issue's What's new section the client's.
- **Docs:** each car updates its pages, linked from `docs/README.md`.


## Read before your car
In your worktree: `rational-trains/instructions/trains.md`, `rational-trains/instructions/reviews.md`, `rational-trains/instructions/cloud-tests.md`, and `AGENTS.md` (the comment rule, #1731: comments only where the code cannot say it, JSDoc + reasons + invariants; a car's size is its code, ≤ 250 code lines). Then the car issue in full, including its last paragraph "Re-read against `main` at the start commit `9df2e13b`" if it has one: that paragraph wins over older text.

## Gate and review rules
- Tests: the full suite only in the cloud, once before the push: `~/.claude/skills/gstack/bin/gstack-evidence run --label tests -- rational-trains/ci/cloud-test.sh` (if gstack-evidence is not at that path, `rational-trains/ci/cloud-test.sh` alone). `pnpm run format` before pushing (Prettier is enforced).
- Local runs only between fixes: `ACME_TEST_WORKERS=2 npx vitest run <path>` or `node --test <file>`, one file or one directory at a time, never two runs at once (lane budget: `ACME_TEST_WORKERS=2 (8 cores, 3 lanes)`).
- A car carries NO version bump and NO release notes: only `changelog.d/<car issue>.md` (a few flat bullets in CHANGELOG.md's house style). Commit with the trailer lines `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_01VCav9hmm8qBa6B9roZ4ZLn`.
- Open the PR against `train/0.5.36.2` (never `main`), no closing keywords for other issues in prose; body ends with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`. Docs: update the pages the car touches, linked from docs/README.md.
- Review: the `train-review` skill (read `rational-trains/skills/train-review/SKILL.md` in your worktree, or `.claude/skills/` if it lives there). Round 1: the reviewers your settings line names; Sonnet's triaged verdict gates. The ladder: round 1 fixes verified real P1+P2; round 2 (Sonnet alone, only after round-1 fixes) fixes a verified real NEW P1 only (a new P2 goes to known issues) unless the car says `Review rounds: 3`. Never a round 4. Reviewers report P1/P2 only; every finding is verified against the code before it counts. Verified known issues (fail silently, P3) go to the train's ONE known-issues issue via `node rational-trains/cloud-reviewer/known-issue.mjs --train 1742 --pr <PR> --id <id>`. Post the car report (`car-report.mjs --post`).
- Do not wait for DeepSeek or Kimi (never gating): name every round-1 reviewer still running when you hand back.
- How to wait: on a PID, a build id, or the exact line a script really prints (its report link, its JSON line, PASS/FAIL). Never poll for text you guessed, never `pgrep -f` with a pattern in the same command.

## Where to stop
Take the car to Ready for Deployment (tests green in the cloud, last review round blocking nothing, car report posted) and STOP. Never merge, never run `release-queue.mjs`, never touch `main` or the train branch directly: the conductor alone releases. Leave your worktree in place.

## What to report back
The PR number and URL, the worktree path, the car's status, the verified findings per round and what was filed as known issues, any file you changed outside the car's touches (and why), every round-1 reviewer still running, and any block: every refused command, with its words quoted.

## Lessons from this train's earlier lanes
- The worktree-isolation guard refuses compound shell commands (heredocs, `cd X && …`, loops, paths computed at runtime) as "too complex to verify". From the start use single plain commands, `git -C <your worktree> …` for git, and the Edit/Write tools for files. Do not copy `apps/web/.env` (refused, and tooling cars need none).
- #1925's boundary check (`rational-trains/lib/boundary.mjs`, `PRODUCT_VALUES`, test `rational-trains/ci/test/boundary-950.test.mjs`) is now on the train branch: system code under `rational-trains/` must not write the first product's values (the owner's name, its time zone, `europe-central2`, its domains, its side label, etc.). Write "the owner" etc.; run `node rational-trains/lib/boundary.mjs` before your cloud run.
- A new bolded rule in an instructions file needs its line in that folder's `INVENTORY.md` (`rules-inventory-1423`), or fold the text into an existing rule.
- `release-queue.mjs` (~796) and `dispatch.mjs` (~796) are at the 800 code-line cap (`rt-max-lines`): put new logic in its own module, with only a call there.
