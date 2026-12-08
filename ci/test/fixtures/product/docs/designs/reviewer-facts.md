# ACME's facts for the reviewers' prompt

The reviewers of every car (Sonnet, Gemini, DeepSeek, Codex at the close-out)
share one prompt, `rational-trains/cloud-reviewer/lib/prompt.mjs`. That prompt
is the **system's** (#950): Rational Trains reviews any product, so it must not
name ACME. What it says about ACME today is the **product's addition** to it,
and this page is where the product keeps it (#1446, the product half of #1444).

## Who reads this page, and when

- `rational-trains.product.conf` names this page as `RT_REVIEW_FACTS`, a key
  of the settings loader's registry (`rational-trains/lib/settings.mjs`, #1440).
- **Every reviewer reads it** (#1444): `reviewFacts` in
  `rational-trains/cloud-reviewer/lib/prompt.mjs`, through `reviewFactsAt` in
  `rational-trains/lib/product.mjs`, puts each section below into its place in
  the system's prompt (`rational-trains/prompts/review/`), which names no
  product.
- It is read **at the review's base commit, never at the PR's head**, the
  `RT_REVIEW_FACTS` line and this page both, from git: a pull request cannot
  rewrite the facts its own review is given. A change here reaches the reviews
  of the pull requests after the one that merges it.
- Each section below holds one fact as a single fenced `text` block, taken
  **byte for byte** (`parseFacts` in `rational-trains/lib/prompts.mjs`). A
  `text` block under a heading the system has no place for, two in one
  section, an empty one, `{{` or a closing tag in one stops every review with
  the line named. `prompts-1444.test.mjs` holds the assembled prompt to the
  one `prompt.mjs` built before the move, so a change here is a change to
  every review: edit a block on purpose, never to tidy its wording, and change
  that test's frozen copy (`test/fixtures/prompt-before-1444.mjs`) in the same
  pull request.
- A section left out leaves its place to the system: no product sentence, no
  blind spots, no calibration step (the steps renumber), the system's own
  format example.

## Product

The product sentence of the reviewer's role (`ROLE`), the words after "The
working directory is the code as it stands after the change: ".

```text
ACME, a React PWA that shows a person their own investment and property records in their chosen currency.
```

## Blind spots

The classes of defect that slipped past same-model review in this codebase
(#402): the whole of `BLIND_SPOTS`, the `<known_blind_spots>` block.

```text
Classes of defect that slipped past earlier review in this codebase: a missing FX rate (must give a dash or null, never 0 or 1:1), null vs 0, NaN reaching a verdict or a display, DST and local-vs-UTC midnight, leap years and 365 vs 365.25 days, partial imports, reversals, hidden accounts or flats, one reader's rows vs everyone's.
```

## Calibration

Step 7 of the task (`TASK`), whole: what [P1] means here (#712), the internal
tooling's ceiling, and the documented session-replay policy of
[Analytics](analytics.md), which a reviewer must list under "Disputed design",
not as a defect.

```text
7. Calibrate [P1] before you use it: a reader's money or data wrong, or shown to another person; a page or an action a reader uses broken; or a security hole. An admin-only page or log, the diagnostics, and the internal tooling under rational-trains/ and tools/ are [P2] at most, unless the defect puts wrong code or data into production or leaks a secret. A documented rule is not a defect: session replay records a reader's own names and figures unmasked on purpose (only input values and the cash balance are masked, docs/designs/analytics.md), so a disagreement goes under "Disputed design".
```

## Example finding

The format example of the task, the lines that name ACME's code: the `File`
line (the example path, `apps/web/src/pages/dashboard/streams.js`) and the
quoted line, as they stand inside the task's example, quote fence included.

````text
File: apps/web/src/pages/dashboard/streams.js:580
Quote:
```
  const month = compute('loanInstalment', { balance: balanceBase, annualRatePct, years: yearsLeft ?? 0 });
```
````
