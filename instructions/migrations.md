# Migrations by hand, and what else a merge does not deploy

Read before applying a migration or deploying anything by hand, and at a
close-out's manual tail (#1443: `CLAUDE.md` names this file and loads none of
it). The three prohibitions stay in `AGENTS.md`, which every session loads:
nothing applies a migration on a merge, never an agent in auto mode, and a
feature ships with its migration left. Each rule is a line or two; its reasons
are on the page it links.

- **A migration's contract statement carries `-- contract: <why>` on the line
  directly above it, and a merged migration is never edited**: new behaviour
  is a new migration (#1504; a product that declares the
  [Supabase migrations check](/docs/designs/product-seams.md#a-reference-adapter-supabase-migrations-1504)
  counts both).
- **Applying is a separate, deliberate job**, in manual mode, one migration at
  a time, dev first, production only after dev is verified.
- **`prod-verify.mjs` names any file nobody applied** (#587,
  `!! migrations on prod: …`; also `node rational-trains/quality/migration-ledger.mjs`).
  A `!!` line is a person's task in manual mode, never applied then and there.
- **Before applying, read the schema, not the ledger**
  (`information_schema.columns`, `pg_constraint`, `pg_proc`), and names out of
  the migration file, never guessed.
- Schema reads and targeted applies go through the Management API with the
  token in the file `RT_SUPABASE_TOKEN_FILE` names (gitignored, never printed):
  `POST https://api.supabase.com/v1/projects/<ref>/database/query`. Refs: dev
  `RT_SUPABASE_DEV`, production `RT_SUPABASE_PROD` (`node
  rational-trains/lib/settings.mjs RT_SUPABASE_DEV` prints one). Afterwards:
  `supabase migration repair --status applied <version>`.

**Nor does merging deploy:**
- **a Supabase function** (#345): `supabase functions deploy <name>` per
  environment, after its migrations; done when
  `GET /v1/projects/<ref>/functions` lists it (the folder is
  `RT_FUNCTIONS_DIR`). Which keys are a function's secrets, and which live
  elsewhere, is the product's doctrine;
- **a service or a template the product deploys by hand** (a service it
  calls, its sign-in mail templates): a person's step, in manual mode, never in
  auto mode. Their commands, and when each runs, are the product's, and live
  in the product doctrine (the page `CLAUDE.md` imports), which every session
  loads.
