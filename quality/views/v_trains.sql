-- A car is its issue (redone in a second PR, one car), while the work sums keep every PR. A train released once
-- per train: its release PR from `train/<Version>` is the train's own row, never a car. Dev Time and Release Time are
-- worked out exactly as the board's fields (statuses.mjs timings()); check-views.mjs holds the two to fixture rows.
-- THE RECORDED ROW FIRST: state, kind, short name and version from trains_latest; else derived from the cars, and
-- state_from says which. A whole-train review with no PR, and the release review on the release PR (codex-release),
-- is no car's: its cost is added here, once; a grill's is the plan's, never the train's (rt#292).
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_trains` AS
WITH cars AS (
  SELECT *
  FROM `{{project}}.{{dataset}}.v_cars`
  WHERE train_issue IS NOT NULL
    AND NOT STARTS_WITH(IFNULL(branch, ''), 'train/')
),
releases AS (
  SELECT
    repo,
    car_issue AS train_issue,
    ARRAY_AGG(STRUCT(pr, version, live_at) ORDER BY merged_at DESC LIMIT 1)[OFFSET(0)] AS r
  FROM `{{project}}.{{dataset}}.v_cars`
  WHERE STARTS_WITH(IFNULL(branch, ''), 'train/') AND merged_at IS NOT NULL AND car_issue IS NOT NULL
  GROUP BY repo, car_issue
),
-- Each car issue's newest PR: the board's times read that PR's ride (combineCars).
car_issues AS (
  SELECT repo, train_issue, car_issue, ARRAY_AGG(pr ORDER BY opened_at DESC LIMIT 1)[OFFSET(0)] AS pr
  FROM cars
  WHERE car_issue IS NOT NULL
  GROUP BY repo, train_issue, car_issue
),
ev AS (
  SELECT c.repo, c.car_issue, e.stage, e.ts, e.detail, STRPOS(IFNULL(e.event_id, ''), ':observed:') > 0 AS observed
  FROM car_issues AS c
  JOIN `{{project}}.{{dataset}}.car_events_latest` AS e ON e.repo = c.repo AND e.detail = CONCAT('#', CAST(c.car_issue AS STRING))
  WHERE e.stage IN ('status_in_progress', 'status_ready', 'status_done')
  UNION ALL
  SELECT c.repo, c.car_issue, e.stage, e.ts, e.detail, STRPOS(IFNULL(e.event_id, ''), ':observed:') > 0
  FROM car_issues AS c
  JOIN `{{project}}.{{dataset}}.car_events_latest` AS e ON e.repo = c.repo AND e.pr = c.pr
  WHERE e.stage IN ('merged', 'live', 'production_verified')
),
-- Done as a tool made it; else production verified; a Done only observed (GitHub's own workflow at the merge) last.
done AS (
  SELECT
    repo,
    car_issue,
    COALESCE(
      MAX(IF(stage = 'status_done' AND NOT observed, ts, NULL)),
      MAX(IF(stage = 'production_verified', ts, NULL)),
      MAX(IF(stage = 'status_done', ts, NULL))
    ) AS done_at
  FROM ev
  GROUP BY repo, car_issue
),
moments AS (
  SELECT
    ev.repo,
    ev.car_issue,
    d.done_at,
    MIN(IF(ev.stage = 'status_in_progress', ev.ts, NULL)) AS started_at,
    -- The last Ready before that Done, so a Done set early by hand cannot leave Release Time empty.
    MAX(IF(ev.stage = 'status_ready' AND (d.done_at IS NULL OR ev.ts <= d.done_at), ev.ts, NULL)) AS ready_at,
    MAX(IF(ev.stage = 'merged', ev.ts, NULL)) AS merged_at,
    MAX(IF(ev.stage = 'merged' AND (d.done_at IS NULL OR ev.ts <= d.done_at), ev.ts, NULL)) AS merged_before_done,
    -- Another release's Done before this one: this release then starts at its own merge.
    MAX(IF(ev.stage = 'status_done' AND NOT ev.observed AND ev.ts < d.done_at, ev.ts, NULL)) AS earlier_release_at,
    -- The product's own live, as v_cars reads it.
    MAX(IF(ev.stage = 'live' AND (ev.detail = 'ratio-app' OR ENDS_WITH(ev.detail, ' (production)')), ev.ts, NULL)) AS live_app_at
  FROM ev
  JOIN done AS d USING (repo, car_issue)
  GROUP BY ev.repo, ev.car_issue, d.done_at
),
ends AS (
  SELECT
    repo,
    car_issue,
    started_at,
    COALESCE(ready_at, merged_at) AS dev_end_at,
    IF(ready_at IS NOT NULL AND NOT IFNULL(earlier_release_at >= ready_at, FALSE), ready_at, COALESCE(merged_before_done, ready_at)) AS release_start_at,
    COALESCE(done_at, live_app_at) AS release_end_at
  FROM moments
),
-- Whole minutes, as the board's fields; unknown (never 0) when a moment is missing or the end precedes the start.
timed AS (
  SELECT
    repo,
    car_issue,
    IF(dev_end_at >= started_at, CAST(ROUND(TIMESTAMP_DIFF(dev_end_at, started_at, MILLISECOND) / 60000) AS INT64), NULL) AS dev_time_min,
    IF(release_end_at >= release_start_at, CAST(ROUND(TIMESTAMP_DIFF(release_end_at, release_start_at, MILLISECOND) / 60000) AS INT64), NULL) AS release_time_min
  FROM ends
),
by_train AS (
  SELECT
    c.repo,
    c.train_issue,
    SUM(t.dev_time_min) AS dev_time_min,
    COUNT(t.dev_time_min) AS dev_time_cars,
    APPROX_QUANTILES(t.release_time_min, 2)[SAFE_OFFSET(1)] AS median_release_time_min,
    COUNT(t.release_time_min) AS release_time_cars
  FROM car_issues AS c
  LEFT JOIN timed AS t USING (repo, car_issue)
  GROUP BY c.repo, c.train_issue
),
-- #1397: a review's pending counts its dropped and stray claims too; those its active findings rows hold unjudged are
-- taken out, so only a kept finding waits.
loose AS (
  SELECT r.repo, r.pr, r.head, r.reviewer, COUNT(*) AS loose_pending
  FROM `{{project}}.{{dataset}}.review_runs_latest` AS r
  JOIN `{{project}}.{{dataset}}.findings_latest` AS f
    ON f.repo = r.repo AND f.pr = r.pr AND f.head = r.head AND f.reviewer = r.reviewer AND f.recorded_at >= r.recorded_at
  WHERE r.pr IS NOT NULL AND r.round IS NOT NULL AND f.kind != 'kept' AND IFNULL(f.verdict, 'pending') = 'pending'
  GROUP BY r.repo, r.pr, r.head, r.reviewer
),
-- #1329, #1409: a car round that kept findings and judged not all of them (pending), or wrote no verdict at all.
unverified AS (
  SELECT r.repo, r.pr, COUNT(DISTINCT r.round) AS unverified_rounds
  FROM `{{project}}.{{dataset}}.review_runs_latest` AS r
  LEFT JOIN loose AS l ON l.repo = r.repo AND l.pr = r.pr AND l.head = r.head AND l.reviewer = r.reviewer
  WHERE r.pr IS NOT NULL AND r.round IS NOT NULL AND IFNULL(r.kept, 1) > 0
    AND (IFNULL(r.pending, 0) - IFNULL(l.loose_pending, 0) > 0 OR IFNULL(r.verified_real, 0) + IFNULL(r.verified_false, 0) + IFNULL(r.design, 0) + IFNULL(r.unchecked, 0) = 0)
  GROUP BY r.repo, r.pr
),
trains AS (
  SELECT
    repo,
    train_issue,
    ANY_VALUE(train_url) AS train_url,
    COUNT(DISTINCT car_issue) AS cars,
    COUNT(DISTINCT IF(state = 'MERGED', car_issue, NULL)) AS merged,
    COUNT(*) AS prs,
    -- By merge time: as strings 0.1.99 sorts after 0.1.100, and an open car's title already carries a version.
    ARRAY_AGG(IF(merged_at IS NULL, NULL, version) IGNORE NULLS ORDER BY merged_at LIMIT 1)[SAFE_OFFSET(0)] AS first_version,
    ARRAY_AGG(IF(merged_at IS NULL, NULL, version) IGNORE NULLS ORDER BY merged_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS last_version,
    COUNTIF(version IS NULL) AS prs_without_version,
    MIN(opened_at) AS started_at,
    MAX(live_at) AS last_live_at,
    TIMESTAMP_DIFF(MAX(live_at), MIN(opened_at), SECOND) / 3600 AS lead_time_hours,
    APPROX_QUANTILES(pr_to_live_min, 2)[OFFSET(1)] AS median_pr_to_live_min,
    SUM(rounds) AS rounds,
    SUM(test_runs) AS test_runs,
    SUM(test_runs_passed) AS test_runs_passed,
    SAFE_DIVIDE(SUM(test_runs_passed), SUM(test_runs)) AS pass_rate,
    SUM(IFNULL(sonnet_kept, 0) + IFNULL(gemini_kept, 0) + IFNULL(codex_kept, 0) + IFNULL(deepseek_kept, 0) + IFNULL(deepseek_agentic_kept, 0) + IFNULL(gemini_toolless_kept, 0) + IFNULL(kimi_agentic_kept, 0)) AS findings_kept,
    SUM(IFNULL(sonnet_real, 0) + IFNULL(gemini_real, 0) + IFNULL(codex_real, 0) + IFNULL(deepseek_real, 0) + IFNULL(deepseek_agentic_real, 0) + IFNULL(gemini_toolless_real, 0) + IFNULL(kimi_agentic_real, 0)) AS findings_real,
    SUM(IFNULL(sonnet_false, 0) + IFNULL(gemini_false, 0) + IFNULL(codex_false, 0) + IFNULL(deepseek_false, 0) + IFNULL(deepseek_agentic_false, 0) + IFNULL(gemini_toolless_false, 0) + IFNULL(kimi_agentic_false, 0)) AS findings_false,
    IFNULL(SUM(unverified_rounds), 0) AS findings_unknown,
    SUM(real_critical) AS real_critical,
    SUM(review_cost_usd) AS review_cost_usd,
    SUM(review_cost_unknown) AS review_cost_unknown,
    SUM(test_cost_usd) AS test_cost_usd,
    SUM(test_cost_unknown) AS test_cost_unknown,
    SUM(to_pay_usd) AS to_pay_usd,
    SUM(to_pay_unknown) AS to_pay_unknown,
    SUM(api_price_usd) AS api_price_usd,
    COUNTIF(api_price_usd IS NULL) AS api_price_unknown,
    SUM(human_hours) AS human_hours
  FROM cars
  LEFT JOIN unverified USING (repo, pr)
  GROUP BY repo, train_issue
),
-- rt_version: the one most of its cars ran (a tie: the last); rt_versions: every one its cars' PRs ran, first-seen order.
version_votes AS (
  SELECT repo, train_issue, ARRAY_AGG(rt_version ORDER BY n DESC, last_at DESC LIMIT 1)[OFFSET(0)] AS rt_version
  FROM (
    SELECT repo, train_issue, rt_version, COUNT(*) AS n, MAX(opened_at) AS last_at
    FROM (
      SELECT repo, train_issue, ARRAY_AGG(rt_version IGNORE NULLS ORDER BY opened_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS rt_version, MAX(opened_at) AS opened_at
      FROM cars
      GROUP BY repo, train_issue, IFNULL(car_issue, -pr)
    )
    WHERE rt_version IS NOT NULL
    GROUP BY repo, train_issue, rt_version
  )
  GROUP BY repo, train_issue
),
version_lists AS (
  SELECT repo, train_issue, ARRAY_AGG(rt_version ORDER BY earliest.opened_at, earliest.o) AS rt_versions
  FROM (
    SELECT repo, train_issue, v AS rt_version, ARRAY_AGG(STRUCT(opened_at, o) ORDER BY opened_at, o LIMIT 1)[OFFSET(0)] AS earliest
    FROM cars, UNNEST(rt_versions) AS v WITH OFFSET AS o
    GROUP BY repo, train_issue, v
  )
  GROUP BY repo, train_issue
),
versions AS (
  SELECT repo, train_issue, version_votes.rt_version, version_lists.rt_versions
  FROM version_lists
  LEFT JOIN version_votes USING (repo, train_issue)
),
whole AS (
  SELECT
    repo,
    train_issue,
    SUM(cost_usd) AS cost_usd,
    COUNTIF(cost_usd IS NULL) AS cost_unknown,
    IFNULL(SUM(IF(billing = 'platform key', cost_usd, 0)), 0) AS to_pay_usd,
    COUNTIF(billing = 'platform key' AND cost_usd IS NULL) AS to_pay_unknown
  FROM `{{project}}.{{dataset}}.review_runs_latest`
  WHERE (pr IS NULL OR source = 'codex-release') AND train_issue IS NOT NULL AND source NOT IN ('grill', 'review')
  GROUP BY repo, train_issue
),
derived AS (
  SELECT
    t.* EXCEPT (repo, prs_without_version)
    REPLACE (
      -- A NULL sum stays NULL and unknown on both sides stays unknown: never a $0 nobody measured.
      IF(w.train_issue IS NULL OR (t.review_cost_usd IS NULL AND w.cost_usd IS NULL), t.review_cost_usd, IFNULL(t.review_cost_usd, 0) + IFNULL(w.cost_usd, 0)) AS review_cost_usd,
      IF(w.train_issue IS NULL, t.review_cost_unknown, IFNULL(t.review_cost_unknown, 0) + w.cost_unknown) AS review_cost_unknown,
      IF(w.train_issue IS NULL, t.to_pay_usd, IFNULL(t.to_pay_usd, 0) + w.to_pay_usd) AS to_pay_usd,
      IF(w.train_issue IS NULL, t.to_pay_unknown, IFNULL(t.to_pay_unknown, 0) + w.to_pay_unknown) AS to_pay_unknown
    ),
    -- Released once: its release is in the store, or its cars carry no version (a running train before its release).
    rel.r.pr IS NOT NULL OR t.prs_without_version > 0 AS released_once,
    rel.r.pr AS release_pr,
    rel.r.version AS release_version,
    rel.r.live_at AS release_live_at,
    -- Dev Time summed: with lanes the cars overlap, so it is more than the wall clock.
    b.dev_time_min,
    b.dev_time_cars,
    b.median_release_time_min,
    b.release_time_cars,
    t.repo
  FROM trains AS t
  LEFT JOIN releases AS rel USING (repo, train_issue)
  LEFT JOIN by_train AS b USING (repo, train_issue)
  LEFT JOIN whole AS w USING (repo, train_issue)
)
SELECT
  d.* EXCEPT (repo),
  COALESCE(rec.state, IF(IF(d.released_once, d.release_live_at, IF(d.merged = d.cars, d.last_live_at, NULL)) IS NOT NULL, 'arrived', 'running')) AS state,
  IF(rec.state IS NOT NULL, 'recorded', 'derived') AS state_from,
  rec.state_at,
  rec.kind,
  rec.short_name,
  COALESCE(rec.version, d.release_version, d.last_version) AS version,
  ver.rt_version,
  ver.rt_versions,
  ARRAY_LENGTH(ver.rt_versions) > 1 AS rt_version_mixed,
  d.repo
FROM derived AS d
LEFT JOIN `{{project}}.{{dataset}}.trains_latest` AS rec USING (repo, train_issue)
LEFT JOIN versions AS ver USING (repo, train_issue)
