# Conductor rules: the roadmap, releases, reviews and trains

> **Status:** superseded · **Issue:** #1443 · **Superseded by:** [the instructions](../../instructions/)

**Status:** MOVED (#1443). This page held the conductor's rules from #948
until #1443; they are now the system's instruction files, one per concern,
in `rational-trains/instructions/`. `CLAUDE.md` names each one and imports
none, so a session that only edits the app no longer carries them, and the
role that needs a file reads it before the step it governs: the conductor's
start, the `train-*` skills, the train templates.

| concern | file |
|---|---|
| the roadmap: milestones, labels, the board | [`roadmap.md`](/instructions/roadmap.md) |
| versions, the two release notes, the queue, the merge | [`release.md`](/instructions/release.md) |
| reviewing a diff, Sonnet and whoever `RT_CAR_REVIEWERS` adds, the ladder of rounds | [`reviews.md`](/instructions/reviews.md) |
| the control issue, lanes, the gate, the close-out | [`trains.md`](/instructions/trains.md) |
| the full suite in the cloud, static analysis, coverage, the reader flows | [`cloud-tests.md`](/instructions/cloud-tests.md) |
| applying a migration by hand, Supabase functions, the product's AI service, the sign-in mails | [`migrations.md`](/instructions/migrations.md) |

Every rule's home, and the check that holds each rule to it, is the
[rules inventory](/instructions/INVENTORY.md). Why the
rules are split this way, and why no reviewer reads them:
Working in the repo (the first product's page `working-in-the-repo.md`).
`git log --follow rational-trains/instructions/trains.md` reaches this page's
history.
