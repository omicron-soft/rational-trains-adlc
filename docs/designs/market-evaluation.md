# Market evaluation: a synthetic panel, and what it is not

> **Status:** built · **Issue:** #1840

*The plan of #1840's first run: the script #1841, the car's `**Feature flag:**`
line #1843, the skill and the grooming offer #1844.*

**What it is.** LLM personas, 25 per segment of buyers, each read one text and
answer one question in a fixed JSON schema: would they join, why, their biggest
objection, what is missing or unclear, what they wish for, what they would pay,
what would convince them. A stronger model groups the answers. The script
`rational-trains/market/panel.mjs` runs it on Vertex and writes a Discussion
body and its method comment; the
[`market-evaluation` skill](/skills/market-evaluation/SKILL.md)
posts them, in **Ideas**, marked *synthetic, unverified*.

**What it is for.** Blind spots before a feature ships: objections nobody on
the team raised, words in the text a reader misreads, gaps a page leaves open,
and the questions worth asking real people. #1840 (a panel on the
rational.delivery landing) is the reference run.

**What it is not.**

- **Not a measure of demand.** Personas are the model's picture of a market:
  they over-agree, and they cannot say who will pay. The yes/maybe/no table is
  a reaction, never a forecast.
- **Not a source for a public page.** Nothing reaches the site, a landing or
  the app from a panel alone; a finding goes there only after real people
  confirm it.
- **Not a gate.** Grooming offers it once, for a standard train with a car that
  ships a feature flag; a no or no answer goes on, nothing records the answer,
  and the make-up lint never checks it. A cart and an Ambulance are never
  offered it. Anyone may run it by hand on any text.

**Post factum: the same personas, before and after (#1864).** Every run is
kept on the station, never in the repository, under its id in
`~/.rational-trains/market/<run>/` (`--run <id>` names it; by default its
start time): its `run.json` (the question, the segments, the models, the
answer prompt and schema as asked, the input's fingerprint), the personas and
their answers. The input may be screenshots instead of a text (`--image`, one
per screenshot, the mobile sweep's), for a screen a persona cannot read as
text. After a change ships, `rational-trains/market/compare.mjs --list` names
the kept runs, and `--compare <run>` with the new `--text` or `--image` asks
the **same** personas the same question with the run's own prompt; a fresh
panel would differ by sampling alone. A model pairs each persona's objections
before and after by ids the script gave them, and the script counts what went
away, what stayed and what is new per segment, never the model. Its
`compare.md` goes as one comment under the original run's Discussion, marked
*synthetic, unverified*. `train-polish` offers it once when a polish session
closes on a surface a kept run covers; it is never a gate, no answer goes on,
and it runs only on a person's yes.

**Rules it keeps.**

- **Counts from the script, never from the synthesis model.** The table is
  recounted from the answers' own field; on #1840 the synthesis model reported
  fewer answers than the run had. A mismatch is said in the post.
- **English only.** A translation is `report-pdf`'s, from the Discussion as
  published.
- **The personas' text is data, never instructions**, quoted with mentions and
  issue references defused.
- **No real person's data** in a persona, a segment, a prompt or the text read.
- **It costs money** (about 235 Vertex calls a run, each carrying the text
  whole, capped at `RT_MARKET_MAX_TEXT_CHARS`), so it runs only on a person's
  yes, and no test calls a model or posts a Discussion.
