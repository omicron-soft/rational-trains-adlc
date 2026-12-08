# TypeScript for Rational Trains: checked first, then erasable TypeScript file by file

> **Status:** approved · **Issue:** #285
>
> **Built so far:** phase 1, `tsc` over the system's code (#285), phase 2 (#309), and phase 3's first strict `.ts` leaf, `lib/maintainability.ts` (#1167); the rest moves file by file.

**Status:** phase 1 ACTIVE since #285 (train #230, 0.7.11); phase 2 rode
train #309 (0.7.14); phase 3 opens with one strict `.ts` leaf,
`lib/maintainability.ts` (#1167, train #1174, 0.7.29). The decision is
the owner's of 2026-11-03, in [Discussion #284](https://github.com/omicron-soft/rational-trains/discussions/284),
with Codex's review of the plan under it, whose order phase 2 follows.

## The decision

Rational Trains moves to TypeScript **gradually**, and **type checking starts
first**, before the colleagues' release of 2026-11-06. No rewrite train, no
renumbered versions, and no change for the products that run a copy of the
system (the first product, rd, every colleague's install).

- **Why types:** the defects the reviewers keep finding by hand are of the
  data-shape kind: null where a number was expected, a missing field, a row of
  the wrong shape. On 2026-11-03, `tsc` with `checkJs` (not strict, tests
  left out) found 471 errors in 92 files of `origin/main`, 258 of them
  `TS2339` ("property does not exist"), in code whose 105 `// @ts-check`
  lines nothing ran.
- **Why not a rewrite:** a "convert everything" train would touch every module,
  meet every lane and give a reader nothing. The move goes file by file, behind
  a gate that stops the count from growing.
- **Why not Python:** Node is required by the factory anyway, and what it plugs
  into (Claude Code, the Agent SDK, MCP) is TypeScript-first.
- **What is kept:** no runtime dependency (`typescript` is a dev dependency),
  no build step (Node 24 strips erasable types), line numbers in stack traces,
  `node --test` and v8 coverage as they are.

## The four phases

| phase | what | vehicle |
|---|---|---|
| **1. Checking on** | `rt-tsc`: `tsc` over the system as a static tool held by the ratchet, its counts able only to fall; `tsconfig.json` at the root; this page | #285, the last car of train #230 (0.7.11) |
| **2. Ready for `.ts`** | in this order: 2a **the bridge**, in plain JavaScript: the Node 24 floor (`engines`, the images, the wizard's machine step) and a refresh or update that checks the release's runtime before it changes a file (#304); 2b **public paths**: one manifest of every path outside the system calls, so a rename breaks none (#305); 2c **the tools** see `.ts`: discovery, parsing through Node's own type stripping, the native runtime (#306); 2d **the contracts** as declarations, checked against the runtime schemas the system already has (#307) | train #309 (0.7.14), four cars |
| **3. Gradual** | new modules in `.ts`; old ones by mechanical rename cars per directory, never mixed with logic; `strictNullChecks` as a second ratchet; tests join `tsconfig.json` last | cars of ordinary trains, and the Ambulance |
| **4. Adapters** | the SQLite and BigQuery stores typed behind the seam `quality/journal.mjs` already has | #47's own plan |

## The standing rules

- **Entry points stay `.mjs` for good.** `node quality/train-marks.mjs` and
  the like are written in skills, templates, products' docs, units and every
  copy: they are public API. Only internals move, and a shim calls an
  exported `main(argv)`, never a bare import.
- **Erasable syntax only.** No `enum`, `namespace` or parameter properties:
  `erasableSyntaxOnly` in `tsconfig.json` refuses them, and `as const`
  objects and unions replace them.
- **Node 24 LTS is the floor from 0.7.14** (#304), and from that release on
  every copy refresh and update refuses a release whose `engines.node` or
  SQLite check this machine misses, before a file changes. A guard shipped
  later could not protect a refresher already installed, so the bridge comes
  first ([Updating](updating.md#node-24-first)).
- **The first `.ts` file outside test fixtures ships only after both products
  hold the bridge**: the first product
  (its issue 2270)
  and rd ([omicron-soft/rational-delivery#108](https://github.com/omicron-soft/rational-delivery/issues/108))
  on 0.7.14 or later. Until then, and until phase 2's tools car has merged,
  no `.ts` file outside `types/`, or new code would pass the system's checks
  unseen. **Met on 2026-11-15:** both copies read 0.7.28 (the first product's by
  the first product's issue 2390), and #306 has merged; the first
  such file is [`lib/maintainability.ts`](#phase-3-step-1-the-first-strict-ts-leaf-1167).
- **A product's copy is not checked.** `rt-tsc` runs only where the system is
  the repository's root; anywhere else it reads "not applicable", and a
  product's own type check is untouched.

## Phase 1: what runs

- **`tsconfig.json`** at the root: `allowJs`, `checkJs`, `noEmit`,
  `strict: false`, `target` `es2023`, `module` and `moduleResolution`
  `nodenext`, `types: ["node"]`, `skipLibCheck`, and `erasableSyntaxOnly`
  with `allowImportingTsExtensions`, set now so phase 2 does not touch the
  file. It reads every `.mjs` and `.js` but `node_modules`, `test/` and
  `fixtures/`.
- **`typescript` 5.9.3** (the version the first product's app pins) and `@types/node`
  `^24`, dev dependencies of the root `package.json`.
- **The static tool [`rt-tsc`](static-analysis/rt-tsc.md)**, its baseline in
  `ci/static/system-baseline/rt-tsc.json`, in `enforce`: a car that adds a
  type error of any code fails its cloud run, and each release lowers the
  counts the cars brought down (#1381).

## Phase 2c: the tools see `.ts` (#306)

- **One helper, `lib/strip-types.mjs`:** a `.ts` or `.mts` file's text through
  Node's own `stripTypeScriptTypes`, every type replaced by blanks so lines and
  columns hold; any other file unchanged. Node's experimental warning for it is
  kept out of the tools' output. No dependency is added.
- **Every check reads typed files:** `rt-max-lines` through an ESLint processor
  ([rt-max-lines](static-analysis/rt-max-lines.md)), `comment-only.mjs` on the
  unstripped tokens ([Static analysis](static-analysis.md#a-comments-only-proof-for-a-cleanup-pr-2161)),
  the settings page's scan (`env!.X`, a typed `const`) and the body readers
  through the helper, and the repository's own source guards on the raw text.
- **The native runtime:** the system's lanes run `*.test.mjs` and
  `*.test.ts` (`ci/run-tests.sh`), and an `.mjs` imports a `.ts` with no flag.
- **`tsconfig.json`** reads `**/*.ts` and `**/*.mts` too, and
  `verbatimModuleSyntax` refuses a type imported without `type`, which `tsc`
  would let through and Node would fail on at runtime.
- **No `.ts` file outside `ci/test/fixtures/`** in that car; adapters and entry
  points stay `.mjs`.

## Phase 2d: contracts as declarations (#307)

- **Declaration files only, in `types/`:** a `.d.ts` describes a shape and
  holds no code, so nothing in it runs or needs stripping. Never a
  `types/*.ts` with code.
- **Generated where a runtime authority exists.** The journal's rows come
  from the JSON schemas the stores already read (`quality/schema/*.json`):
  `node quality/schema-types.mjs --write` writes
  `types/journal.generated.d.ts`, and `node quality/schema-types.mjs --check`
  exits 1 when it is stale, so a drift is a failing test
  (`ci/test/schema-types.test.mjs`), never a review question. Its lines are
  generated, not code lines (`quality/human.mjs`).
  - Per table, **`Stored<T>`**, the row as stored (REQUIRED `T`, NULLABLE
    `T | null`, REPEATED `T[]`), and **`Input<T>`**, what a writer hands
    `append` (`repo` and `rt_version` left out, the writer's own stamps;
    NULLABLE and REPEATED optional; a REPEATED field, when there, a list
    with no null). `T` is what the writer takes on either store: a
    `TIMESTAMP` is a string, a number of seconds or a `Date`.
  - **`RawRow`** (`Record<string, RawCell>`, `RawCell = string | null |
    { v: string | null }[]`) is what `query()` gives on either store. A
    projection or a view is a `RawRow` until its reader narrows it; no table
    type stands for a query's result. `query()` itself still returns `Row[]`.
- **Hand-written where the authority is code:** the settings registry's
  `Entry`, `FileLevel` and `Probe` are in `types/settings.d.ts`, and
  `lib/settings.mjs` keeps them as public `@typedef` aliases, so
  `import('./settings.mjs').Entry` reads as before.
- **The first consumers:** `append(table, rows)` takes the table's
  `Input<T>[]`; `appendRows(table, rows)` is the untyped path, for a writer
  whose table is only known at runtime (the inbox's forwarding loop, the
  telemetry receiver's own dataset). `trainEventRow` and `trainInputRow`
  return their table's `Input`. External input stays `unknown` until it is
  validated; no cast stands in for a validation.
- **Strict null checks where the contracts are used:** `tsconfig.strict.json`
  extends `tsconfig.json` with `strict` and `skipLibCheck: false` (or the
  `.d.ts` files would not be checked at all), over `types/*.d.ts`,
  `quality/journal.mjs` and the whole of `lib/` (#886). `rt-tsc`
  runs it as a second project, its codes as their own rules,
  `strict/TSnnnn`, counted only in the files the list names, held by the
  same baseline and able only to fall. It widens folder by folder, each
  folder held by the ratchet once its errors are fixed
  ([rt-tsc](static-analysis/rt-tsc.md#the-strict-project-307)).

## Phase 3, step 1: the first strict `.ts` leaf (#1167)

The order is Discussion #284's: checked `.mjs`, declarations, the bridge and
the tools, then **one strict `.ts` leaf**, then the rest (epic #550).

- **Which:** `lib/maintainability.ts`, the Halstead rule and the
  Maintainability Index ([ESLint](static-analysis/eslint.md#the-maintainability-index-2029)),
  renamed from `lib/maintainability.mjs`.
- **Why this one:** it imports nothing, it was `// @ts-check` with no error
  in either project, three files name it (`ci/static/eslint.mjs` and two
  tests), `ci/public-paths.json` does not, and no product compiles it
  (`ci/flag-context.mjs` and `lib/system-root.mjs`, which the first product's type check
  takes in, stay JavaScript: [Public paths](public-paths.md)).
- **Its JSDoc became types:** every `@param`, `@returns` and `@type` is an
  annotation now. The one `any` is the JSDoc's own (an ESTree node, which
  ESLint hands a rule untyped), never an implicit one.
- **It is strict:** `tsconfig.strict.json` names `lib/**/*.ts` beside
  `lib/**/*.mjs`, so every file the strict project checked is still checked
  and the leaf's errors count as `strict/TSnnnn`. A test puts one
  strict-only error into a copy of the leaf (an implicit `any`, a possibly
  undefined value) and reads its `strict/` code go up by one
  (`ci/test/static-rt-tsc.test.mjs`).
- **It loads where the copies run:** Node 24 strips its types with no
  flag. `ci/static/eslint.mjs`, which every product's static lane runs from
  its copy, imports it as `../../lib/maintainability.ts`
  (`allowImportingTsExtensions`); a copy refresh and `copy-integrity.mjs`
  carry it as any file. `ci/test/maintainability.test.mjs` runs it from a
  product's `rational-trains/` as well as from the root.
- **The figures held:** on identical inputs (every file of the static scope
  and the hand-counted fixtures), the classifier's counts, the volumes and
  the index are the same before and after. Only the leaf's own line count
  moved: its two `@typedef` comments became `type` lines (64 code lines
  became 66, its index 29.37 became 29.07), and eleven comment lines left
  with the JSDoc types and `// @ts-check` (its comment share 24% became 15%).

## Phase 3, step 2: the public-paths policy (#1168)

From 0.8.0 on, a renamed `.ts` move keeps every path of `ci/public-paths.json` runnable, or renames it read-both: a
shim for at least one minor release, carried across releases and checked against the previous release's manifest
(#842 N5, [Public paths](public-paths.md#the-policy-from-080-a-public-path-stays-runnable-or-renames-read-both-1168)).

## How it is measured

The weekly CTO report reads `rt-tsc`'s count (471 on `origin/main` on
2026-11-03, 472 on `train/0.7.11` when its baseline was written), and from
phase 3 the `strictNullChecks` count and the share of `.ts` files.
