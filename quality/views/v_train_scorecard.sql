-- NULL IS "NOT MEASURED", NEVER 0: a tool that ran and found nothing is 0. Open known issues are not in this store
-- (history.mjs adds them from GitHub). A reviewer's pair and the coverage carry `<key>_state` (measured, incomplete,
-- not run, off by policy, failing) and `<key>_note`; the moments in `policy` are the rulings', not anything the data says.
-- THE TRAIN'S RUN: the newest PASSED run, no coverage build, no uncommitted changes, of (1) its release PR, else (2)
-- with no release in the store, a release-queue run of a car THAT MERGED, never a car's own run. THE SECOND IS NOT A
-- FALLBACK FOR THE FIRST: a release in the store whose run is not has no run, and no static figure.
-- COVERAGE: the newest coverage build started while the train rode, for a train released once ONLY on its own
-- `train/<Version>` branch; its verdict is not asked. No own build: the nightly on main nearest AFTER the release
-- (coverage_source, coverage_note). The changed lines' coverage is the own build's only.
-- WORSE: `<figure>_worse` compares with the LAST TRAIN BEFORE IT THAT HAS ONE, by its first PR's day; NULL: nothing
-- to compare. Lower is worse for coverage and precision, higher for everything else.
-- RELIABILITY: 7 days after the release; a window still open is shown, never marked nor compared with. No session:
-- NULL, never 0 (a 0 would be a baseline the next train is marked worse against).
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_train_scorecard` AS
WITH trains AS (
  SELECT
    repo,
    train_issue,
    train_url,
    started_at,
    cars,
    merged,
    released_once,
    release_pr,
    release_version,
    first_version,
    last_version,
    IF(released_once, release_live_at, IF(merged = cars, last_live_at, NULL)) AS released_at,
    -- Before the 0.5 scheme a hotfix was a car like any other, and nothing tells one apart.
    IF(released_once, release_version, IF(REGEXP_CONTAINS(IFNULL(last_version, ''), r'^\d+\.\d+\.\d+\.0$'), last_version, NULL)) AS version,
    dev_time_min,
    dev_time_cars,
    median_release_time_min
  FROM `{{project}}.{{dataset}}.v_trains`
),
-- #1986: each repository's own rulings, reliability.mjs's too; a repository with none is judged by none.
policy AS (
  SELECT
    repo,
    MAX(IF(moment = 'no_per_car_codex_from', `at`, NULL)) AS no_per_car_codex_from,
    MAX(IF(moment = 'deepseek_from', `at`, NULL)) AS deepseek_from,
    MAX(IF(moment = 'deepseek_closeout_from', `at`, NULL)) AS deepseek_closeout_from,
    MAX(IF(moment = 'reliability_from', `at`, NULL)) AS reliability_from
  FROM `{{project}}.{{dataset}}.policy_moments_latest`
  GROUP BY repo
),
cars AS (
  SELECT repo, pr, car_issue, train_issue, state, rounds, set_reviewers
  FROM `{{project}}.{{dataset}}.v_cars`
  WHERE train_issue IS NOT NULL AND NOT STARTS_WITH(IFNULL(branch, ''), 'train/')
),
-- 0.5.15.1 and 0.5.15.2 follow 0.5.15.0, whatever issue they close: a hotfix is seldom a car.
manual AS (
  SELECT repo, REGEXP_EXTRACT(version, r'^(\d+\.\d+\.\d+)\.[1-9]\d*$') AS line, COUNT(DISTINCT version) AS releases
  FROM `{{project}}.{{dataset}}.v_cars`
  WHERE state = 'MERGED' AND REGEXP_CONTAINS(IFNULL(version, ''), r'^\d+\.\d+\.\d+\.[1-9]\d*$')
  GROUP BY repo, line
),
rounds AS (
  SELECT
    repo,
    train_issue,
    SAFE_DIVIDE(SUM(rounds), COUNT(DISTINCT IF(rounds > 0, car_issue, NULL))) AS rounds_per_car,
    -- #1570: the list a car's PR was open under (cars_latest); a train with none recorded keeps the policy's cutoff.
    LOGICAL_OR(CONCAT(',', LOWER(REPLACE(set_reviewers, ' ', '')), ',') LIKE '%,codex,%') AS codex_configured
  FROM cars
  GROUP BY repo, train_issue
),
-- A close-out reviewer's pair is its own, never added into the per-car one; one with any verdicts_unknown review: NULL.
reviewers AS (
  SELECT
    repo,
    train_issue,
    SUM(IF(reviewer = 'sonnet', verified_real, NULL)) AS sonnet_real,
    SUM(IF(reviewer = 'sonnet', verified_false, NULL)) AS sonnet_false,
    SUM(IF(reviewer = 'gemini', verified_real, NULL)) AS gemini_real,
    SUM(IF(reviewer = 'gemini', verified_false, NULL)) AS gemini_false,
    -- gemini_toolless: a pair of its own, never added into Gemini's; lib/reviewers.mjs `series` names the pairs.
    SUM(IF(reviewer = 'gemini_toolless', verified_real, NULL)) AS gemini_toolless_real,
    SUM(IF(reviewer = 'gemini_toolless', verified_false, NULL)) AS gemini_toolless_false,
    SUM(IF(reviewer = 'codex', verified_real, NULL)) AS codex_real,
    SUM(IF(reviewer = 'codex', verified_false, NULL)) AS codex_false,
    -- A car's DeepSeek, either harness: one model, one pair.
    SUM(IF(reviewer IN ('deepseek', 'deepseek_agentic'), verified_real, NULL)) AS deepseek_real,
    SUM(IF(reviewer IN ('deepseek', 'deepseek_agentic'), verified_false, NULL)) AS deepseek_false,
    IF(LOGICAL_OR(reviewer = 'codex close-out' AND verdicts_unknown > 0), NULL, SUM(IF(reviewer = 'codex close-out', verified_real, NULL))) AS codex_closeout_real,
    IF(LOGICAL_OR(reviewer = 'codex close-out' AND verdicts_unknown > 0), NULL, SUM(IF(reviewer = 'codex close-out', verified_false, NULL))) AS codex_closeout_false,
    IF(LOGICAL_OR(reviewer = 'deepseek_agentic close-out' AND verdicts_unknown > 0), NULL, SUM(IF(reviewer = 'deepseek_agentic close-out', verified_real, NULL))) AS deepseek_closeout_real,
    IF(LOGICAL_OR(reviewer = 'deepseek_agentic close-out' AND verdicts_unknown > 0), NULL, SUM(IF(reviewer = 'deepseek_agentic close-out', verified_false, NULL))) AS deepseek_closeout_false
  -- #702: a series whose every run failed (#736) reviewed nothing: its 0 / 0 is no figure of the train.
  FROM (SELECT * REPLACE (IF(reviews = 0, NULL, verified_real) AS verified_real, IF(reviews = 0, NULL, verified_false) AS verified_false) FROM `{{project}}.{{dataset}}.v_reviewer_stats`)
  WHERE train_issue IS NOT NULL AND reviewer IN ('sonnet', 'gemini', 'gemini_toolless', 'codex', 'deepseek', 'deepseek_agentic', 'codex close-out', 'deepseek_agentic close-out')
  GROUP BY repo, train_issue
),
-- #1570: a train whose per-car Codex runs all failed (#736) has no measurement; the reason in ladder.mjs FAILURES' words.
codex_runs AS (
  SELECT
    repo,
    train_issue,
    IF(COUNTIF(failed IS NULL) > 0, NULL, CASE WHEN LOGICAL_OR(failed = 'balance') THEN 'no balance' WHEN LOGICAL_OR(failed = 'quota') THEN 'over quota' ELSE 'failing' END) AS codex_failure
  FROM `{{project}}.{{dataset}}.review_runs_facts`
  WHERE train_issue IS NOT NULL AND reviewer = 'codex'
  GROUP BY repo, train_issue
),
briefs AS (
  SELECT
    repo,
    train_issue,
    reviewer,
    COUNT(*) AS briefs,
    COUNTIF(verified_real IS NULL) AS unread,
    STRING_AGG(IF(verified_real IS NULL, CONCAT('#', CAST(pr AS STRING)), NULL), ', ' ORDER BY pr) AS unread_prs
  FROM `{{project}}.{{dataset}}.review_runs_facts`
  WHERE train_issue IS NOT NULL AND reviewer IN ('codex close-out', 'deepseek_agentic close-out')
  GROUP BY repo, train_issue, reviewer
),
-- A train from before the first known-issue row has no figure.
known_events AS (
  SELECT c.repo, c.train_issue, e.stage, e.event_id, e.ts
  FROM `{{project}}.{{dataset}}.car_events_latest` AS e
  JOIN cars AS c ON c.repo = e.repo AND c.pr = e.pr
  WHERE e.stage IN ('known_issue_filed', 'known_issue_fixed')
),
known_filed AS (
  SELECT
    repo,
    train_issue,
    COUNT(DISTINCT IF(stage = 'known_issue_filed', event_id, NULL)) AS left_known,
    COUNT(DISTINCT IF(stage = 'known_issue_fixed', event_id, NULL)) AS fixed_in_ride
  FROM known_events
  GROUP BY repo, train_issue
),
-- From the raw journal: the latest view keeps a re-recorded item's newer ts, which would move the cutoff later.
known_since AS (
  SELECT c.repo, MIN(e.ts) AS first_at
  FROM `{{project}}.{{dataset}}.car_events` AS e
  JOIN cars AS c ON c.repo = COALESCE(e.repo, '{{repo}}') AND c.pr = e.pr
  WHERE e.stage IN ('known_issue_filed', 'known_issue_fixed')
  GROUP BY c.repo
),
compute AS (
  SELECT repo, train_issue, runs, cost_usd, unpriced_runs
  FROM `{{project}}.{{dataset}}.v_compute_costs`
  WHERE grain = 'train' AND train_issue IS NOT NULL
),
-- The share is NULL exactly when the window held no session, and then so is the count.
reliability AS (
  SELECT repo, train_issue, ts AS read_until, exception_session_pct, IF(exception_session_pct IS NULL, NULL, new_error_types) AS new_error_types, detail
  FROM `{{project}}.{{dataset}}.train_events_latest`
  WHERE stage = 'prod_reliability'
),
-- The release PR is left out: it is the cars' lines again.
size_rows AS (
  SELECT
    repo,
    train_issue,
    recorded,
    large,
    max_code_lines,
    bare_partial,
    PERCENTILE_CONT(bare_code_lines, 0.5) OVER (PARTITION BY repo, train_issue) AS median_bare,
    PERCENTILE_CONT(code_lines, 0.5) OVER (PARTITION BY repo, train_issue) AS median_code,
    PERCENTILE_CONT(total_lines, 0.5) OVER (PARTITION BY repo, train_issue) AS median_total
  FROM `{{project}}.{{dataset}}.v_pr_size`
  WHERE train_issue IS NOT NULL AND NOT release_pr
),
sizes AS (
  SELECT
    repo,
    train_issue,
    COUNT(*) AS merged_prs,
    COUNTIF(recorded) AS sized_prs,
    COUNTIF(large) AS large_prs,
    COUNTIF(recorded AND max_code_lines IS NULL) AS uncapped_prs,
    MIN(IF(recorded, max_code_lines, NULL)) AS cap_min,
    MAX(IF(recorded, max_code_lines, NULL)) AS cap_max,
    COUNTIF(bare_partial) AS partial_prs,
    ANY_VALUE(median_bare) AS median_bare,
    ANY_VALUE(median_code) AS median_code,
    ANY_VALUE(median_total) AS median_total
  FROM size_rows
  GROUP BY repo, train_issue
),
-- Of any test scope: an affected run narrows Vitest alone; its static stage and typed share are the whole tree's.
runs AS (
  SELECT repo, run_id, car_pr, label, started_at, type_checked_pct
  FROM `{{project}}.{{dataset}}.test_runs_cars`
  WHERE verdict = 'PASSED' AND NOT IFNULL(coverage_build, FALSE) AND NOT IFNULL(dirty, FALSE) AND car_pr IS NOT NULL
),
-- A rule's count is taken only through its tool's `ok` below: no row under a tool that ran is 0, under one that did not, NULL.
static AS (
  SELECT
    s.repo,
    s.run_id,
    COUNTIF(s.kind = 'tool') AS tools,
    COUNTIF(s.kind = 'tool' AND s.status IN ('did not run', 'unavailable', 'failed')) AS tools_not_run,
    STRING_AGG(IF(s.kind = 'tool' AND s.status IN ('did not run', 'unavailable', 'failed'), s.tool, NULL), ', ' ORDER BY s.tool) AS tools_not_run_names,
    -- Every tool the registry ran that has no column below (a product's, #475), with its findings.
    STRING_AGG(IF(s.kind = 'tool' AND s.status = 'ok' AND s.tool NOT IN ('eslint', 'jscpd', 'knip', 'depcruise', 'osv', 'semgrep', 'deps', 'rt-tsc', 'rt-max-lines', 'crapper'), CONCAT(s.tool, ' ', IFNULL(CAST(s.count AS STRING), 'ran')), NULL), ', ' ORDER BY s.tool) AS other_tools,
    LOGICAL_OR(s.kind = 'tool' AND s.tool = 'eslint' AND s.status = 'ok') AS eslint_ok,
    LOGICAL_OR(s.kind = 'tool' AND s.tool = 'jscpd' AND s.status = 'ok') AS jscpd_ok,
    LOGICAL_OR(s.kind = 'tool' AND s.tool = 'knip' AND s.status = 'ok') AS knip_ok,
    LOGICAL_OR(s.kind = 'tool' AND s.tool = 'depcruise' AND s.status = 'ok') AS depcruise_ok,
    LOGICAL_OR(s.kind = 'tool' AND s.tool = 'osv' AND s.status = 'ok') AS osv_ok,
    LOGICAL_OR(s.kind = 'tool' AND s.tool = 'semgrep' AND s.status = 'ok') AS semgrep_ok,
    LOGICAL_OR(s.kind = 'tool' AND s.tool = 'deps' AND s.status = 'ok') AS deps_ok,
    LOGICAL_OR(s.kind = 'tool' AND s.tool = 'rt-tsc' AND s.status = 'ok') AS rt_tsc_ok,
    LOGICAL_OR(s.kind = 'tool' AND s.tool = 'rt-max-lines' AND s.status = 'ok') AS rt_max_lines_ok,
    LOGICAL_OR(s.kind = 'tool' AND s.tool = 'rt-max-lines' AND s.status != 'not applicable') AS rt_max_lines_applies,
    -- tsconfig.strict.json's codes are strict/TSnnnn (#307), every other rule tsconfig.json's.
    SUM(IF(s.kind = 'rule' AND s.tool = 'rt-tsc' AND NOT STARTS_WITH(s.rule, 'strict/'), s.count, NULL)) AS tsc_errors,
    SUM(IF(s.kind = 'rule' AND s.tool = 'rt-tsc' AND STARTS_WITH(s.rule, 'strict/'), s.count, NULL)) AS tsc_strict_errors,
    -- ESLint's figure is the rules the ratchet holds; a `reportOnly` rule is counted beside it, never in it.
    -- #1292: a `<rule>:excess` row sums distances above a limit, no finding.
    SUM(IF(s.kind = 'rule' AND s.tool = 'eslint' AND s.held AND NOT ENDS_WITH(s.rule, ':excess'), s.count, NULL)) AS eslint_findings,
    SUM(IF(s.kind = 'rule' AND s.tool = 'eslint' AND NOT s.held AND NOT ENDS_WITH(s.rule, ':excess'), s.count, NULL)) AS eslint_reported,
    COUNTIF(s.kind = 'rule' AND s.tool = 'eslint' AND s.held AND NOT ENDS_WITH(s.rule, ':excess')) AS eslint_rules_held,
    SUM(IF(s.kind = 'rule' AND s.tool = 'eslint' AND s.held AND STARTS_WITH(s.rule, 'sonarjs/') AND NOT ENDS_WITH(s.rule, ':excess'), s.count, NULL)) AS sonarjs_findings,
    -- The factory's long files are rt-max-lines' (#975), a product's ESLint's.
    SUM(IF(s.kind = 'rule' AND s.tool IN ('eslint', 'rt-max-lines') AND s.rule = 'max-lines', s.count, NULL)) AS files_over_800_lines,
    -- No row when the second pass ran out of time: NULL, though ESLint ran.
    MAX(IF(s.kind = 'metric' AND s.tool = 'eslint' AND s.rule = 'complexity-max', s.value, NULL)) AS complexity_max,
    MAX(IF(s.kind = 'metric' AND s.tool = 'eslint' AND s.rule = 'cognitive-max', s.value, NULL)) AS cognitive_max,
    MAX(IF(s.kind = 'metric' AND s.tool = 'eslint' AND s.rule = 'cognitive-p90', s.value, NULL)) AS cognitive_p90,
    SUM(IF(s.kind = 'rule' AND s.tool = 'jscpd' AND s.rule = 'duplicated-lines', s.count, NULL)) AS duplicated_lines,
    MAX(IF(s.kind = 'metric' AND s.tool = 'jscpd' AND s.rule = 'percentage', s.value, NULL)) AS duplication_pct,
    SUM(IF(s.kind = 'rule' AND s.tool = 'knip' AND s.rule = 'unused-exports', s.count, NULL)) AS unused_exports,
    -- import-cycle counts imports that are part of a cycle, not cycles.
    SUM(IF(s.kind = 'rule' AND s.tool = 'depcruise' AND s.rule = 'import-cycle', s.count, NULL)) AS cycle_imports,
    SUM(IF(s.kind = 'rule' AND s.tool = 'osv' AND s.rule = 'critical', s.count, NULL)) AS osv_critical,
    SUM(IF(s.kind = 'rule' AND s.tool = 'osv' AND s.rule = 'high', s.count, NULL)) AS osv_high,
    MAX(IF(s.kind = 'tool' AND s.tool = 'semgrep', s.count, NULL)) AS semgrep_findings,
    SUM(IF(s.kind = 'rule' AND s.tool = 'semgrep' AND LOWER(IFNULL(s.severity, '')) = 'error', s.count, NULL)) AS semgrep_error,
    SUM(IF(s.kind = 'rule' AND s.tool = 'semgrep' AND LOWER(IFNULL(s.severity, '')) = 'warning', s.count, NULL)) AS semgrep_warning,
    SUM(IF(s.kind = 'rule' AND s.tool = 'semgrep' AND LOWER(IFNULL(s.severity, '')) = 'info', s.count, NULL)) AS semgrep_info,
    -- A deps half that was not counted writes no rule row: NULL, though the tool ran.
    SUM(IF(s.kind = 'rule' AND s.tool = 'deps' AND STARTS_WITH(s.rule, 'dependabot-'), s.count, NULL)) AS dependabot_open,
    SUM(IF(s.kind = 'rule' AND s.tool = 'deps' AND s.rule = 'outdated-major', s.count, NULL)) AS outdated_major
  FROM `{{project}}.{{dataset}}.static_findings_latest` AS s
  GROUP BY s.repo, s.run_id
),
-- Nothing in the store names a train's branch before its release.
train_branches AS (
  SELECT repo, pr, ANY_VALUE(branch) AS branch
  FROM `{{project}}.{{dataset}}.v_cars`
  WHERE STARTS_WITH(IFNULL(branch, ''), 'train/')
  GROUP BY repo, pr
),
-- A coverage build with crapper's result, coverage figures or none: the factory's builds have no Vitest summary.
crap_builds AS (
  SELECT
    r.repo,
    r.run_id,
    r.started_at,
    r.branch,
    r.label,
    LOGICAL_OR(s.kind = 'tool' AND s.status = 'ok') AS ok,
    SUM(IF(s.kind = 'rule' AND s.rule = 'crap-over-30', s.count, NULL)) AS over_30
  FROM `{{project}}.{{dataset}}.test_runs_cars` AS r
  JOIN `{{project}}.{{dataset}}.static_findings_latest` AS s ON s.repo = r.repo AND s.run_id = r.run_id AND s.tool = 'crapper'
  WHERE IFNULL(r.coverage_build, FALSE) AND NOT IFNULL(r.dirty, FALSE) AND IFNULL(r.scope, 'full') = 'full'
  GROUP BY r.repo, r.run_id, r.started_at, r.branch, r.label
),
-- #2179: each read of a CTE expands it again, and v_trains read once per window was more than BigQuery's planner takes.
-- So `trains` is read once, in `windows`, joined to one list of what any train's window may hold, a row of each `kind`.
window_rows AS (
  SELECT repo, 'release' AS kind, 1 AS tier, run_id, started_at AS ts, car_pr, NULL AS train_issue, NULL AS branch, NULL AS label, type_checked_pct,
    NULL AS lines_pct, NULL AS branches_pct, NULL AS changed_lines_pct, NULL AS changed_branches_pct, NULL AS ok, NULL AS over_30, NULL AS duration_min
  FROM runs
  UNION ALL
  SELECT c.repo, 'queue', 2, r.run_id, r.started_at, r.car_pr, c.train_issue, NULL, NULL, r.type_checked_pct, NULL, NULL, NULL, NULL, NULL, NULL, NULL
  FROM cars AS c
  JOIN runs AS r ON r.repo = c.repo AND r.car_pr = c.pr
  WHERE r.label = 'release-queue' AND c.state = 'MERGED'
  UNION ALL
  SELECT repo, 'coverage', NULL, run_id, started_at, NULL, NULL, branch, label, NULL,
    coverage_lines_pct, coverage_branches_pct, coverage_changed_lines_pct, coverage_changed_branches_pct, NULL, NULL, NULL
  FROM `{{project}}.{{dataset}}.test_runs_cars`
  WHERE coverage_lines_pct IS NOT NULL AND NOT IFNULL(dirty, FALSE) AND IFNULL(scope, 'full') = 'full'
  UNION ALL
  SELECT repo, 'crap', NULL, run_id, started_at, NULL, NULL, branch, label, NULL, NULL, NULL, NULL, NULL, ok, over_30, NULL
  FROM crap_builds
  UNION ALL
  SELECT repo, 'probe', NULL, NULL, recorded_at, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
  FROM (SELECT DISTINCT repo, recorded_at FROM `{{project}}.{{dataset}}.probe_runs_latest`)
  UNION ALL
  SELECT repo, 'outage', NULL, NULL, started_at, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, duration_min
  FROM `{{project}}.{{dataset}}.v_incidents`
),
-- Availability is measured only where the probe watched the window: a run in the 15 minutes up to the release, and its
-- gaps in the 7 days (as v_incidents', the window's end counted as the run after its last) at most 1% of them.
windows AS (
  SELECT
    ANY_VALUE(train_row) AS train,
    ARRAY_AGG(IF(kind IN ('release', 'queue'), STRUCT(run_id, ts AS started_at, kind AS run_of, type_checked_pct), NULL) IGNORE NULLS ORDER BY tier, ts DESC LIMIT 1)[SAFE_OFFSET(0)] AS run,
    ARRAY_AGG(IF(kind = 'coverage' AND own, STRUCT(run_id, ts AS started_at, lines_pct, branches_pct, changed_lines_pct, changed_branches_pct), NULL) IGNORE NULLS ORDER BY ts DESC LIMIT 1)[SAFE_OFFSET(0)] AS coverage,
    ARRAY_AGG(IF(kind = 'coverage' AND after, STRUCT(run_id, ts AS started_at, lines_pct, branches_pct), NULL) IGNORE NULLS ORDER BY ts LIMIT 1)[SAFE_OFFSET(0)] AS nightly,
    -- The coverage build's own window and branch rules, then the first nightly on main after the release.
    ARRAY_AGG(IF(kind = 'crap' AND (own OR after), STRUCT(run_id, ts AS started_at, ok, over_30, IF(own, 'own build', 'nightly on main') AS source), NULL) IGNORE NULLS ORDER BY IF(own, 1, 2), IF(own, -1, 1) * UNIX_MICROS(ts) LIMIT 1)[SAFE_OFFSET(0)] AS crap,
    COUNTIF(kind = 'probe' AND ts >= train_row.released_at) AS probe_runs,
    MIN(IF(kind = 'probe', ts, NULL)) AS probe_first_at,
    SUM(IF(kind = 'probe' AND TIMESTAMP_DIFF(next_at, ts, MILLISECOND) > 15 * 60 * 1000, GREATEST(TIMESTAMP_DIFF(next_at, GREATEST(ts, train_row.released_at), SECOND), 0), 0)) AS unwatched_s,
    COUNTIF(kind = 'outage') AS outages,
    AVG(IF(kind = 'outage', duration_min, NULL)) AS mttr_min
  FROM (
    SELECT
      t AS train_row,
      w.*,
      -- A train released once: only a build on its own branch, never on `main`; with no branch (b.branch NULL), none.
      w.ts >= t.started_at
        AND w.ts <= COALESCE(t.released_at, CURRENT_TIMESTAMP())
        AND (NOT t.released_once OR IFNULL(w.branch, '') != 'main')
        AND (NOT t.released_once OR w.branch = b.branch) AS own,
      t.released_at IS NOT NULL AND w.label = 'coverage-daily' AND w.branch = 'main' AND w.ts >= t.released_at AS after,
      IFNULL(LEAD(w.ts) OVER (PARTITION BY t.repo, t.train_issue, w.kind ORDER BY w.ts), TIMESTAMP_ADD(t.released_at, INTERVAL 7 DAY)) AS next_at
    FROM trains AS t
    LEFT JOIN train_branches AS b ON b.repo = t.repo AND b.pr = t.release_pr
    LEFT JOIN window_rows AS w
      ON w.repo = t.repo
      AND CASE w.kind
        WHEN 'release' THEN w.car_pr = t.release_pr
        -- Only with no release in the store: a car's queue run is an earlier tree than the one released.
        WHEN 'queue' THEN w.train_issue = t.train_issue AND t.release_pr IS NULL
        WHEN 'probe' THEN w.ts >= TIMESTAMP_SUB(t.released_at, INTERVAL 15 MINUTE) AND w.ts < TIMESTAMP_ADD(t.released_at, INTERVAL 7 DAY)
        WHEN 'outage' THEN w.ts >= t.released_at AND w.ts < TIMESTAMP_ADD(t.released_at, INTERVAL 7 DAY)
        ELSE w.ts >= t.started_at OR w.ts >= t.released_at
      END
  )
  GROUP BY train_row.repo, train_row.train_issue
),
train_windows AS (
  SELECT
    w.train.*,
    w.* EXCEPT (train, probe_runs, probe_first_at, unwatched_s),
    w.probe_runs > 0 AND w.probe_first_at <= w.train.released_at AS watched,
    CURRENT_TIMESTAMP() < TIMESTAMP_ADD(w.train.released_at, INTERVAL 7 DAY) AS open,
    w.probe_runs > 0 AND w.probe_first_at <= w.train.released_at AND (CURRENT_TIMESTAMP() < TIMESTAMP_ADD(w.train.released_at, INTERVAL 7 DAY) OR w.unwatched_s <= 7 * 86400 / 100) AS counted
  FROM windows AS w
),
figures AS (
  SELECT
    t.repo,
    t.train_issue,
    t.train_url,
    t.started_at,
    t.cars,
    t.merged,
    t.released_once,
    t.release_version,
    t.first_version,
    t.last_version,
    t.released_at IS NOT NULL AS released,
    t.released_at,
    -- Counted so far: a hotfix made next week raises it then.
    IF(t.version IS NULL OR t.released_at IS NULL, NULL, IFNULL(m.releases, 0)) AS manual_releases_after,
    COALESCE(t.coverage.lines_pct, t.nightly.lines_pct) AS coverage_lines_pct,
    COALESCE(t.coverage.branches_pct, t.nightly.branches_pct) AS coverage_branches_pct,
    COALESCE(t.coverage.run_id, t.nightly.run_id) AS coverage_run_id,
    COALESCE(t.coverage.started_at, t.nightly.started_at) AS coverage_at,
    CASE WHEN t.coverage.run_id IS NOT NULL THEN 'own build' WHEN t.nightly.run_id IS NOT NULL THEN 'nightly on main' END AS coverage_source,
    IF(t.coverage.run_id IS NOT NULL OR t.nightly.run_id IS NOT NULL, 'measured', 'not run') AS coverage_state,
    CASE
      WHEN t.coverage.run_id IS NOT NULL THEN NULL
      WHEN t.nightly.run_id IS NOT NULL THEN FORMAT('nightly on main, %d h after the release', TIMESTAMP_DIFF(t.nightly.started_at, t.released_at, HOUR))
      WHEN t.released_at IS NULL THEN 'no build of its own yet: the close-out takes one'
      ELSE 'no build of its own, and no nightly on main since its release'
    END AS coverage_note,
    IF(t.released_once, t.coverage.changed_lines_pct, NULL) AS coverage_changed_lines_pct,
    IF(t.released_once, t.coverage.changed_branches_pct, NULL) AS coverage_changed_branches_pct,
    t.run.type_checked_pct AS type_checked_pct,
    IF(s.rt_tsc_ok, IFNULL(s.tsc_errors, 0), NULL) AS tsc_errors,
    IF(s.rt_tsc_ok, IFNULL(s.tsc_strict_errors, 0), NULL) AS tsc_strict_errors,
    -- Its build is named even where crapper did not run in it: a failed measurement is NULL, never an older build's.
    IF(t.crap.ok, IFNULL(t.crap.over_30, 0), NULL) AS crap_over_30,
    t.crap.run_id AS crap_run_id,
    t.crap.started_at AS crap_run_at,
    t.crap.source AS crap_source,
    IF(s.eslint_ok, IFNULL(s.eslint_findings, 0), NULL) AS eslint_findings,
    IF(s.eslint_ok, IFNULL(s.eslint_reported, 0), NULL) AS eslint_reported,
    IF(s.eslint_ok, s.eslint_rules_held, NULL) AS eslint_rules_held,
    IF(s.eslint_ok, IFNULL(s.sonarjs_findings, 0), NULL) AS sonarjs_findings,
    IF(s.jscpd_ok, IFNULL(s.duplicated_lines, 0), NULL) AS duplicated_lines,
    IF(s.jscpd_ok, s.duplication_pct, NULL) AS duplication_pct,
    IF(IF(s.rt_max_lines_applies, s.rt_max_lines_ok, s.eslint_ok), IFNULL(s.files_over_800_lines, 0), NULL) AS files_over_800_lines,
    IF(s.eslint_ok, s.complexity_max, NULL) AS complexity_max,
    IF(s.eslint_ok, s.cognitive_max, NULL) AS cognitive_max,
    IF(s.eslint_ok, s.cognitive_p90, NULL) AS cognitive_p90,
    IF(s.knip_ok, IFNULL(s.unused_exports, 0), NULL) AS unused_exports,
    IF(s.depcruise_ok, IFNULL(s.cycle_imports, 0), NULL) AS cycle_imports,
    IF(s.osv_ok, IFNULL(s.osv_critical, 0), NULL) AS osv_critical,
    IF(s.osv_ok, IFNULL(s.osv_high, 0), NULL) AS osv_high,
    IF(s.semgrep_ok, s.semgrep_findings, NULL) AS semgrep_findings,
    IF(s.semgrep_ok, IFNULL(s.semgrep_error, 0), NULL) AS semgrep_error,
    IF(s.semgrep_ok, IFNULL(s.semgrep_warning, 0), NULL) AS semgrep_warning,
    IF(s.semgrep_ok, IFNULL(s.semgrep_info, 0), NULL) AS semgrep_info,
    IF(s.deps_ok, s.dependabot_open, NULL) AS dependabot_open,
    IF(s.deps_ok, s.outdated_major, NULL) AS outdated_major,
    IF(s.tools > 0, s.tools, NULL) AS static_tools,
    IF(s.tools > 0, s.tools_not_run, NULL) AS static_tools_not_run,
    s.tools_not_run_names AS static_tools_not_run_names,
    s.other_tools AS static_other_tools,
    IF(s.tools > 0, t.run.run_id, NULL) AS static_run_id,
    IF(s.tools > 0, t.run.started_at, NULL) AS static_run_at,
    IF(s.tools > 0, t.run.run_of, NULL) AS static_run_of,
    ROUND(SAFE_DIVIDE(t.dev_time_min, t.dev_time_cars), 1) AS dev_time_per_car_min,
    t.dev_time_min,
    t.dev_time_cars,
    t.median_release_time_min,
    ROUND(r.rounds_per_car, 2) AS rounds_per_car,
    cm.runs AS compute_runs,
    ROUND(cm.cost_usd, 2) AS compute_cost_usd,
    cm.unpriced_runs AS compute_unpriced_runs,
    -- Only when every merged car PR has its lines recorded: a part is not the train's figure.
    IF(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs, sz.sized_prs, NULL) AS sized_cars,
    -- A partial PR's bare lines, and so its `large`, are an over-count: never in the headline's median or share.
    IF(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs AND sz.partial_prs = 0, ROUND(sz.median_bare, 1), NULL) AS median_bare_code_lines_per_car,
    IF(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs, ROUND(sz.median_code, 1), NULL) AS median_code_lines_per_car,
    IF(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs, ROUND(sz.median_total, 1), NULL) AS median_total_lines_per_car,
    -- A car whose cap is unknown has no `large` (#801): no share then, and the caps beside it are the ones counted.
    IF(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs AND sz.partial_prs = 0 AND sz.uncapped_prs = 0, ROUND(100 * sz.large_prs / sz.sized_prs, 1), NULL) AS large_cars_pct,
    IF(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs AND sz.partial_prs = 0 AND sz.uncapped_prs = 0, sz.cap_min, NULL) AS large_cap_min,
    IF(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs AND sz.partial_prs = 0 AND sz.uncapped_prs = 0, sz.cap_max, NULL) AS large_cap_max,
    v.sonnet_real,
    v.sonnet_false,
    SAFE_DIVIDE(v.sonnet_real, v.sonnet_real + v.sonnet_false) AS sonnet_precision,
    v.gemini_real,
    v.gemini_false,
    SAFE_DIVIDE(v.gemini_real, v.gemini_real + v.gemini_false) AS gemini_precision,
    v.gemini_toolless_real,
    v.gemini_toolless_false,
    SAFE_DIVIDE(v.gemini_toolless_real, v.gemini_toolless_real + v.gemini_toolless_false) AS gemini_toolless_precision,
    IF(cx.codex_failure IS NULL, v.codex_real, NULL) AS codex_real,
    IF(cx.codex_failure IS NULL, v.codex_false, NULL) AS codex_false,
    IF(cx.codex_failure IS NULL, SAFE_DIVIDE(v.codex_real, v.codex_real + v.codex_false), NULL) AS codex_precision,
    v.deepseek_real,
    v.deepseek_false,
    SAFE_DIVIDE(v.deepseek_real, v.deepseek_real + v.deepseek_false) AS deepseek_precision,
    v.codex_closeout_real,
    v.codex_closeout_false,
    SAFE_DIVIDE(v.codex_closeout_real, v.codex_closeout_real + v.codex_closeout_false) AS codex_closeout_precision,
    v.deepseek_closeout_real,
    v.deepseek_closeout_false,
    SAFE_DIVIDE(v.deepseek_closeout_real, v.deepseek_closeout_real + v.deepseek_closeout_false) AS deepseek_closeout_precision,
    IF(v.sonnet_real IS NOT NULL, 'measured', 'not run') AS sonnet_state,
    IF(v.sonnet_real IS NOT NULL, NULL, 'no review of its cars recorded') AS sonnet_note,
    IF(v.gemini_real IS NOT NULL, 'measured', 'not run') AS gemini_state,
    IF(v.gemini_real IS NOT NULL, NULL, 'no review of its cars recorded') AS gemini_note,
    -- A shadow trial: most trains have none, and that is no gap.
    IF(v.gemini_toolless_real IS NOT NULL, 'measured', 'not run') AS gemini_toolless_state,
    IF(v.gemini_toolless_real IS NOT NULL, NULL, '#1023: a shadow trial, on no car of this train') AS gemini_toolless_note,
    CASE
      WHEN cx.codex_failure IS NOT NULL THEN 'failing'
      WHEN v.codex_real IS NOT NULL THEN 'measured'
      WHEN r.codex_configured THEN 'not run'
      WHEN t.started_at >= p.no_per_car_codex_from THEN 'off by policy'
      ELSE 'not run'
    END AS codex_state,
    CASE
      WHEN cx.codex_failure IS NOT NULL THEN cx.codex_failure
      WHEN v.codex_real IS NOT NULL THEN NULL
      WHEN r.codex_configured THEN 'configured, no review of its cars recorded'
      WHEN t.started_at >= p.no_per_car_codex_from THEN '#479: no per-car Codex'
      ELSE 'no review of its cars recorded'
    END AS codex_note,
    IF(v.deepseek_real IS NOT NULL, 'measured', 'not run') AS deepseek_state,
    CASE WHEN v.deepseek_real IS NOT NULL THEN NULL WHEN COALESCE(t.released_at, CURRENT_TIMESTAMP()) < p.deepseek_from THEN 'did not exist before 0.5.13 (#848)' ELSE 'no review of its cars recorded' END AS deepseek_note,
    CASE WHEN v.codex_closeout_real IS NOT NULL THEN 'measured' WHEN bc.unread > 0 THEN 'incomplete' ELSE 'not run' END AS codex_closeout_state,
    CASE
      WHEN v.codex_closeout_real IS NOT NULL THEN NULL
      WHEN bc.unread > 0 THEN FORMAT('%d of %d briefs read; unread: %s', bc.briefs - bc.unread, bc.briefs, IFNULL(bc.unread_prs, 'a review of the whole train'))
      WHEN t.released_at IS NULL THEN 'the close-out has not run yet'
      ELSE 'no close-out review recorded'
    END AS codex_closeout_note,
    CASE WHEN v.deepseek_closeout_real IS NOT NULL THEN 'measured' WHEN bd.unread > 0 THEN 'incomplete' ELSE 'not run' END AS deepseek_closeout_state,
    CASE
      WHEN v.deepseek_closeout_real IS NOT NULL THEN NULL
      WHEN bd.unread > 0 THEN FORMAT('%d of %d briefs read; unread: %s', bd.briefs - bd.unread, bd.briefs, IFNULL(bd.unread_prs, 'a review of the whole train'))
      WHEN COALESCE(t.released_at, CURRENT_TIMESTAMP()) < p.deepseek_from THEN 'did not exist before 0.5.13 (#848)'
      -- Parked when its close-out came (its release), not when it started.
      WHEN COALESCE(t.released_at, CURRENT_TIMESTAMP()) < p.deepseek_closeout_from THEN '#891: parked'
      WHEN t.released_at IS NULL THEN 'the close-out has not run yet'
      ELSE 'no close-out review recorded'
    END AS deepseek_closeout_note,
    IF(k.train_issue IS NULL AND (ks.first_at IS NULL OR t.started_at < ks.first_at), NULL, IFNULL(k.fixed_in_ride, 0)) AS known_issues_fixed_in_ride,
    IF(k.train_issue IS NULL AND (ks.first_at IS NULL OR t.started_at < ks.first_at), NULL, IFNULL(k.left_known, 0)) AS known_issues_left,
    rl.exception_session_pct AS prod_exception_session_pct,
    rl.new_error_types AS prod_new_error_types,
    CASE
      WHEN rl.train_issue IS NULL THEN 'not run'
      WHEN t.released_at IS NOT NULL AND TIMESTAMP_DIFF(rl.read_until, t.released_at, SECOND) >= 7 * 86400 - 60 THEN 'measured'
      ELSE 'window open'
    END AS prod_reliability_state,
    CASE
      WHEN rl.train_issue IS NOT NULL THEN rl.detail
      WHEN t.released_at IS NULL THEN 'not released yet'
      WHEN t.released_at < p.reliability_from THEN 'released before the team was marked in PostHog (#589)'
      ELSE 'no reading recorded yet'
    END AS prod_reliability_note,
    -- Availability: NULL where the probe did not watch the window, never 0; no mark until there is a trend.
    CASE
      WHEN NOT IFNULL(t.watched, FALSE) THEN 'not run'
      WHEN t.open THEN 'window open'
      WHEN NOT t.counted THEN 'partly watched'
      ELSE 'measured'
    END AS prod_availability_state,
    IF(t.counted, IFNULL(t.outages, 0), NULL) AS prod_outages,
    IF(t.counted, ROUND(t.mttr_min, 1), NULL) AS prod_mttr_min
  FROM train_windows AS t
  LEFT JOIN rounds AS r USING (repo, train_issue)
  LEFT JOIN reviewers AS v USING (repo, train_issue)
  LEFT JOIN codex_runs AS cx USING (repo, train_issue)
  LEFT JOIN compute AS cm USING (repo, train_issue)
  LEFT JOIN sizes AS sz USING (repo, train_issue)
  -- After the joins USING (repo, ...): one ON a repo before them would make theirs ambiguous.
  LEFT JOIN manual AS m ON m.repo = t.repo AND m.line = REGEXP_EXTRACT(t.version, r'^(\d+\.\d+\.\d+)\.0$')
  LEFT JOIN briefs AS bc ON bc.repo = t.repo AND bc.train_issue = t.train_issue AND bc.reviewer = 'codex close-out'
  LEFT JOIN briefs AS bd ON bd.repo = t.repo AND bd.train_issue = t.train_issue AND bd.reviewer = 'deepseek_agentic close-out'
  LEFT JOIN known_filed AS k ON k.repo = t.repo AND k.train_issue = t.train_issue
  LEFT JOIN reliability AS rl ON rl.repo = t.repo AND rl.train_issue = t.train_issue
  LEFT JOIN static AS s ON s.repo = t.repo AND s.run_id = t.run.run_id
  LEFT JOIN policy AS p ON p.repo = t.repo
  LEFT JOIN known_since AS ks ON ks.repo = t.repo
)
SELECT
  f.* EXCEPT (repo),
  f.manual_releases_after > LAST_VALUE(f.manual_releases_after IGNORE NULLS) OVER before AS manual_releases_after_worse,
  f.coverage_lines_pct < LAST_VALUE(f.coverage_lines_pct IGNORE NULLS) OVER before AS coverage_lines_pct_worse,
  f.coverage_branches_pct < LAST_VALUE(f.coverage_branches_pct IGNORE NULLS) OVER before AS coverage_branches_pct_worse,
  f.type_checked_pct < LAST_VALUE(f.type_checked_pct IGNORE NULLS) OVER before AS type_checked_pct_worse,
  f.tsc_errors > LAST_VALUE(f.tsc_errors IGNORE NULLS) OVER before AS tsc_errors_worse,
  f.tsc_strict_errors > LAST_VALUE(f.tsc_strict_errors IGNORE NULLS) OVER before AS tsc_strict_errors_worse,
  f.crap_over_30 > LAST_VALUE(f.crap_over_30 IGNORE NULLS) OVER before AS crap_over_30_worse,
  f.eslint_findings > LAST_VALUE(f.eslint_findings IGNORE NULLS) OVER before AS eslint_findings_worse,
  f.sonarjs_findings > LAST_VALUE(f.sonarjs_findings IGNORE NULLS) OVER before AS sonarjs_findings_worse,
  f.duplicated_lines > LAST_VALUE(f.duplicated_lines IGNORE NULLS) OVER before AS duplicated_lines_worse,
  f.duplication_pct > LAST_VALUE(f.duplication_pct IGNORE NULLS) OVER before AS duplication_pct_worse,
  f.files_over_800_lines > LAST_VALUE(f.files_over_800_lines IGNORE NULLS) OVER before AS files_over_800_lines_worse,
  f.complexity_max > LAST_VALUE(f.complexity_max IGNORE NULLS) OVER before AS complexity_max_worse,
  f.cognitive_max > LAST_VALUE(f.cognitive_max IGNORE NULLS) OVER before AS cognitive_max_worse,
  f.cognitive_p90 > LAST_VALUE(f.cognitive_p90 IGNORE NULLS) OVER before AS cognitive_p90_worse,
  f.unused_exports > LAST_VALUE(f.unused_exports IGNORE NULLS) OVER before AS unused_exports_worse,
  f.cycle_imports > LAST_VALUE(f.cycle_imports IGNORE NULLS) OVER before AS cycle_imports_worse,
  f.osv_critical > LAST_VALUE(f.osv_critical IGNORE NULLS) OVER before AS osv_critical_worse,
  f.osv_high > LAST_VALUE(f.osv_high IGNORE NULLS) OVER before AS osv_high_worse,
  f.semgrep_findings > LAST_VALUE(f.semgrep_findings IGNORE NULLS) OVER before AS semgrep_findings_worse,
  f.semgrep_error > LAST_VALUE(f.semgrep_error IGNORE NULLS) OVER before AS semgrep_error_worse,
  f.semgrep_warning > LAST_VALUE(f.semgrep_warning IGNORE NULLS) OVER before AS semgrep_warning_worse,
  f.semgrep_info > LAST_VALUE(f.semgrep_info IGNORE NULLS) OVER before AS semgrep_info_worse,
  f.static_tools_not_run > LAST_VALUE(f.static_tools_not_run IGNORE NULLS) OVER before AS static_tools_not_run_worse,
  f.dev_time_per_car_min > LAST_VALUE(f.dev_time_per_car_min IGNORE NULLS) OVER before AS dev_time_per_car_min_worse,
  f.median_release_time_min > LAST_VALUE(f.median_release_time_min IGNORE NULLS) OVER before AS median_release_time_min_worse,
  f.rounds_per_car > LAST_VALUE(f.rounds_per_car IGNORE NULLS) OVER before AS rounds_per_car_worse,
  f.median_bare_code_lines_per_car > LAST_VALUE(f.median_bare_code_lines_per_car IGNORE NULLS) OVER before AS median_bare_code_lines_per_car_worse,
  f.large_cars_pct > LAST_VALUE(f.large_cars_pct IGNORE NULLS) OVER before AS large_cars_pct_worse,
  f.sonnet_precision < LAST_VALUE(f.sonnet_precision IGNORE NULLS) OVER before AS sonnet_precision_worse,
  f.gemini_precision < LAST_VALUE(f.gemini_precision IGNORE NULLS) OVER before AS gemini_precision_worse,
  f.gemini_toolless_precision < LAST_VALUE(f.gemini_toolless_precision IGNORE NULLS) OVER before AS gemini_toolless_precision_worse,
  f.codex_precision < LAST_VALUE(f.codex_precision IGNORE NULLS) OVER before AS codex_precision_worse,
  f.deepseek_precision < LAST_VALUE(f.deepseek_precision IGNORE NULLS) OVER before AS deepseek_precision_worse,
  f.codex_closeout_precision < LAST_VALUE(f.codex_closeout_precision IGNORE NULLS) OVER before AS codex_closeout_precision_worse,
  f.deepseek_closeout_precision < LAST_VALUE(f.deepseek_closeout_precision IGNORE NULLS) OVER before AS deepseek_closeout_precision_worse,
  -- Reliability: only a whole window is marked, and only a whole window is compared with.
  IF(f.prod_reliability_state = 'measured', f.prod_exception_session_pct > LAST_VALUE(IF(f.prod_reliability_state = 'measured', f.prod_exception_session_pct, NULL) IGNORE NULLS) OVER before, NULL) AS prod_exception_session_pct_worse,
  IF(f.prod_reliability_state = 'measured', f.prod_new_error_types > LAST_VALUE(IF(f.prod_reliability_state = 'measured', f.prod_new_error_types, NULL) IGNORE NULLS) OVER before, NULL) AS prod_new_error_types_worse,
  f.repo
FROM figures AS f
WINDOW before AS (PARTITION BY f.repo ORDER BY f.started_at, f.train_issue ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
