# Elegant Objects for the factory's new modules

> **Status:** built · **Issue:** #1164

**Status:** ACTIVE since #1164 (train 0.7.29), the owner's decision on
Discussion #1140 (2026-11-14): *"A + B, for the factory's own code only."*

**Whom it binds.** A car's developer writing a **new module of the factory's
own code** (the folders of `RT_STATIC_SOURCE`). Existing modules are **not
rewritten** for it: #1140's option C (every module in this form, about 310
cars) stays rejected. A car that changes an old module keeps that module's
shape.

**Where it stops.** It is this repository's working rule, never a product's:
nothing in `skills/`, `instructions/`, the setup wizard, the templates or a
product's doctrine names it, a product's lint gains none of its rules, and
the counts below are taken only where the system is the repository
(`ci/test/factory-eslint-880.test.mjs` holds the first two).

## The rules

| rule | in practice | held by |
|---|---|---|
| **No classes** | no `class`, no `this`; behaviour lives in closures | `no-restricted-syntax` (`ClassDeclaration`, `ClassExpression`, `ThisExpression`), a ratchet |
| **At most four parameters** | a fifth value is an object, or the function is two functions | `max-params` at 4, a ratchet |
| **An object is a factory function returning `Object.freeze({...})`** | `exclusive(file)` returns `Object.freeze({ take, release })`; its state stays in the closure, nobody sets a field | review |
| **Decorators over option flags** | `patient(exclusive(file), 5).take()`, not `hold(file, { waitS: 5 })`: a mode is a wrapper with the same face, never an option the callee branches on | review |
| **No `null` in a new contract between modules** | a new export returns an object that says what happened (`hold.won()`), or throws; `null` stays inside a module, where it changes no caller | counted, never held |
| **Waits stay loops** | a poll or a retry is a `for (;;)` with an `await` inside, never a function that calls itself again | review |

**Why waits stay loops** (#1140 §3, finding 3). Written as recursion, an
endless wait becomes an endless promise chain: one more pending promise per
poll, about 18,000 an hour for a lock waited on for ever at 200 ms. A loop
holds one.

**Why `null` and `let` are only counted** (#1140 §4). In the factory's own
fix history their density has a weak link to fixes (ρ 0.11 and 0.12, at the
edge of significance), and file length a stronger one. Removing `null` is an
API change across modules, not a local edit, so no file-by-file ratchet can
hold it. The counts are kept to measure that again.

## What the ratchet holds, and what it counts

- **Held** (`eslint.factory.config.mjs`, warnings the baseline
  `ci/static/system-baseline/eslint.json` holds): `max-params` and
  `no-restricted-syntax`, at the counts of #1164's cloud run, entered as a
  raise with the owner's approval (#1704). They may stay or go down, never up;
  a new class or a fifth parameter fails the cloud run.
- **Counted, never held**: `null-count`, `null-per-kloc`, `let-var-count` and
  `let-var-per-kloc`, metric rows of the ESLint tool, from the second pass of
  `ci/static/eslint.mjs` (the `null` literals and the `let` and `var`
  declarations, and each per 1,000 code lines). ESLint has no core rule that
  only counts them, so they are telemetry beside the Maintainability Index
  ([ESLint](static-analysis/eslint.md#the-factorys-own-lint-880)).
- **Not checked**: "no comments" waits for TypeScript (#1140 §6, item 3);
  until then the JSDoc types are the typing, and the comment rule (#2160)
  stands.
