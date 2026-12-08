-- twin of quality/views/v_trains.sql 90f520b4be36
-- bool: released_once, rt_version_mixed
-- array: rt_versions
CREATE VIEW v_trains AS
WITH cars AS (
  SELECT *
  FROM v_cars
  WHERE train_issue IS NOT NULL
    AND NOT starts_with(IFNULL(branch, ''), 'train/')
),
releases AS (
  SELECT
    repo,
    car_issue AS train_issue,
    newest(pr, merged_at) AS release_pr,
    newest(version, merged_at) AS release_version,
    newest(live_at, merged_at) AS release_live_at
  FROM v_cars
  WHERE starts_with(IFNULL(branch, ''), 'train/') AND merged_at IS NOT NULL AND car_issue IS NOT NULL
  GROUP BY repo, car_issue
),
car_issues AS (
  SELECT repo, train_issue, car_issue, newest(pr, opened_at) AS pr
  FROM cars
  WHERE car_issue IS NOT NULL
  GROUP BY repo, train_issue, car_issue
),
ev AS (
  SELECT c.repo, c.car_issue, e.stage, e.ts, e.detail, instr(IFNULL(e.event_id, ''), ':observed:') > 0 AS observed
  FROM car_issues AS c
  JOIN car_events_latest AS e ON e.repo = c.repo AND e.detail = concat('#', CAST(c.car_issue AS TEXT))
  WHERE e.stage IN ('status_in_progress', 'status_ready', 'status_done')
  UNION ALL
  SELECT c.repo, c.car_issue, e.stage, e.ts, e.detail, instr(IFNULL(e.event_id, ''), ':observed:') > 0
  FROM car_issues AS c
  JOIN car_events_latest AS e ON e.repo = c.repo AND e.pr = c.pr
  WHERE e.stage IN ('merged', 'live', 'production_verified')
),
done AS (
  SELECT
    repo,
    car_issue,
    COALESCE(
      MAX(if(stage = 'status_done' AND NOT observed, ts, NULL)),
      MAX(if(stage = 'production_verified', ts, NULL)),
      MAX(if(stage = 'status_done', ts, NULL))
    ) AS done_at
  FROM ev
  GROUP BY repo, car_issue
),
moments AS (
  SELECT
    ev.repo,
    ev.car_issue,
    d.done_at,
    MIN(if(ev.stage = 'status_in_progress', ev.ts, NULL)) AS started_at,
    MAX(if(ev.stage = 'status_ready' AND (d.done_at IS NULL OR ev.ts <= d.done_at), ev.ts, NULL)) AS ready_at,
    MAX(if(ev.stage = 'merged', ev.ts, NULL)) AS merged_at,
    MAX(if(ev.stage = 'merged' AND (d.done_at IS NULL OR ev.ts <= d.done_at), ev.ts, NULL)) AS merged_before_done,
    MAX(if(ev.stage = 'status_done' AND NOT ev.observed AND ev.ts < d.done_at, ev.ts, NULL)) AS earlier_release_at,
    MAX(if(ev.stage = 'live' AND (ev.detail = '{{old_live_project}}' OR ends_with(ev.detail, '{{production_mark}}')), ev.ts, NULL)) AS live_app_at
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
    if(ready_at IS NOT NULL AND NOT IFNULL(earlier_release_at >= ready_at, FALSE), ready_at, COALESCE(merged_before_done, ready_at)) AS release_start_at,
    COALESCE(done_at, live_app_at) AS release_end_at
  FROM moments
),
timed AS (
  SELECT
    repo,
    car_issue,
    if(dev_end_at >= started_at, CAST(ROUND(CAST((dev_end_at - started_at) * 1000 AS INTEGER) / 60000.0) AS INTEGER), NULL) AS dev_time_min,
    if(release_end_at >= release_start_at, CAST(ROUND(CAST((release_end_at - release_start_at) * 1000 AS INTEGER) / 60000.0) AS INTEGER), NULL) AS release_time_min
  FROM ends
),
by_train AS (
  SELECT
    c.repo,
    c.train_issue,
    SUM(t.dev_time_min) AS dev_time_min,
    COUNT(t.dev_time_min) AS dev_time_cars,
    approx_quantile(t.release_time_min, 2, 1) AS median_release_time_min,
    COUNT(t.release_time_min) AS release_time_cars
  FROM car_issues AS c
  LEFT JOIN timed AS t USING (repo, car_issue)
  GROUP BY c.repo, c.train_issue
),
loose AS (
  SELECT r.repo, r.pr, r.head, r.reviewer, COUNT(*) AS loose_pending
  FROM review_runs_latest AS r
  JOIN findings_latest AS f
    ON f.repo = r.repo AND f.pr = r.pr AND f.head = r.head AND f.reviewer = r.reviewer AND f.recorded_at >= r.recorded_at
  WHERE r.pr IS NOT NULL AND r.round IS NOT NULL AND f.kind != 'kept' AND IFNULL(f.verdict, 'pending') = 'pending'
  GROUP BY r.repo, r.pr, r.head, r.reviewer
),
unverified AS (
  SELECT r.repo, r.pr, COUNT(DISTINCT r.round) AS unverified_rounds
  FROM review_runs_latest AS r
  LEFT JOIN loose AS l ON l.repo = r.repo AND l.pr = r.pr AND l.head = r.head AND l.reviewer = r.reviewer
  WHERE r.pr IS NOT NULL AND r.round IS NOT NULL AND IFNULL(r.kept, 1) > 0
    AND (IFNULL(r.pending, 0) - IFNULL(l.loose_pending, 0) > 0 OR IFNULL(r.verified_real, 0) + IFNULL(r.verified_false, 0) + IFNULL(r.design, 0) + IFNULL(r.unchecked, 0) = 0)
  GROUP BY r.repo, r.pr
),
trains AS (
  SELECT
    repo,
    train_issue,
    any_value(train_url) AS train_url,
    COUNT(DISTINCT car_issue) AS cars,
    COUNT(DISTINCT if(state = 'MERGED', car_issue, NULL)) AS merged,
    COUNT(*) AS prs,
    oldest_nonnull(if(merged_at IS NULL, NULL, version), merged_at) AS first_version,
    newest_nonnull(if(merged_at IS NULL, NULL, version), merged_at) AS last_version,
    countif(version IS NULL) AS prs_without_version,
    MIN(opened_at) AS started_at,
    MAX(live_at) AS last_live_at,
    CAST(MAX(live_at) - MIN(opened_at) AS INTEGER) / 3600.0 AS lead_time_hours,
    approx_quantile(pr_to_live_min, 2, 1) AS median_pr_to_live_min,
    SUM(rounds) AS rounds,
    SUM(test_runs) AS test_runs,
    SUM(test_runs_passed) AS test_runs_passed,
    safe_divide(SUM(test_runs_passed), SUM(test_runs)) AS pass_rate,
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
    countif(api_price_usd IS NULL) AS api_price_unknown,
    SUM(human_hours) AS human_hours
  FROM cars
  LEFT JOIN unverified USING (repo, pr)
  GROUP BY repo, train_issue
),
version_votes AS (
  SELECT repo, train_issue, newest(rt_version, n, last_at) AS rt_version
  FROM (
    SELECT repo, train_issue, rt_version, COUNT(*) AS n, MAX(opened_at) AS last_at
    FROM (
      SELECT repo, train_issue, newest_nonnull(rt_version, opened_at) AS rt_version, MAX(opened_at) AS opened_at
      FROM cars
      GROUP BY repo, train_issue, IFNULL(car_issue, -pr)
    )
    WHERE rt_version IS NOT NULL
    GROUP BY repo, train_issue, rt_version
  )
  GROUP BY repo, train_issue
),
version_lists AS (
  SELECT repo, train_issue, json_group_array(rt_version ORDER BY first_opened_at, first_o) AS rt_versions
  FROM (
    SELECT c.repo, c.train_issue, v.value AS rt_version, oldest(c.opened_at, c.opened_at, v.key) AS first_opened_at, oldest(v.key, c.opened_at, v.key) AS first_o
    FROM cars AS c, json_each(c.rt_versions) AS v
    GROUP BY c.repo, c.train_issue, v.value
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
    countif(cost_usd IS NULL) AS cost_unknown,
    IFNULL(SUM(if(billing = 'platform key', cost_usd, 0)), 0) AS to_pay_usd,
    countif(billing = 'platform key' AND cost_usd IS NULL) AS to_pay_unknown
  FROM review_runs_latest
  WHERE (pr IS NULL OR source = 'codex-release') AND train_issue IS NOT NULL AND source NOT IN ('grill', 'review')
  GROUP BY repo, train_issue
),
derived AS (
  SELECT
    t.*,
    rel.release_pr IS NOT NULL OR t.prs_without_version > 0 AS released_once,
    rel.release_pr,
    rel.release_version,
    rel.release_live_at,
    b.dev_time_min,
    b.dev_time_cars,
    b.median_release_time_min,
    b.release_time_cars,
    w.train_issue AS whole_train,
    w.cost_usd AS whole_cost_usd,
    w.cost_unknown AS whole_cost_unknown,
    w.to_pay_usd AS whole_to_pay_usd,
    w.to_pay_unknown AS whole_to_pay_unknown
  FROM trains AS t
  LEFT JOIN releases AS rel USING (repo, train_issue)
  LEFT JOIN by_train AS b USING (repo, train_issue)
  LEFT JOIN whole AS w USING (repo, train_issue)
)
SELECT
  d.train_issue,
  d.train_url,
  d.cars,
  d.merged,
  d.prs,
  d.first_version,
  d.last_version,
  d.started_at,
  d.last_live_at,
  d.lead_time_hours,
  d.median_pr_to_live_min,
  d.rounds,
  d.test_runs,
  d.test_runs_passed,
  d.pass_rate,
  d.findings_kept,
  d.findings_real,
  d.findings_false,
  d.findings_unknown,
  d.real_critical,
  if(d.whole_train IS NULL OR (d.review_cost_usd IS NULL AND d.whole_cost_usd IS NULL), d.review_cost_usd, IFNULL(d.review_cost_usd, 0) + IFNULL(d.whole_cost_usd, 0)) AS review_cost_usd,
  if(d.whole_train IS NULL, d.review_cost_unknown, IFNULL(d.review_cost_unknown, 0) + d.whole_cost_unknown) AS review_cost_unknown,
  d.test_cost_usd,
  d.test_cost_unknown,
  if(d.whole_train IS NULL, d.to_pay_usd, IFNULL(d.to_pay_usd, 0) + d.whole_to_pay_usd) AS to_pay_usd,
  if(d.whole_train IS NULL, d.to_pay_unknown, IFNULL(d.to_pay_unknown, 0) + d.whole_to_pay_unknown) AS to_pay_unknown,
  d.api_price_usd,
  d.api_price_unknown,
  d.human_hours,
  d.released_once,
  d.release_pr,
  d.release_version,
  d.release_live_at,
  d.dev_time_min,
  d.dev_time_cars,
  d.median_release_time_min,
  d.release_time_cars,
  COALESCE(rec.state, if(if(d.released_once, d.release_live_at, if(d.merged = d.cars, d.last_live_at, NULL)) IS NOT NULL, 'arrived', 'running')) AS state,
  if(rec.state IS NOT NULL, 'recorded', 'derived') AS state_from,
  rec.state_at,
  rec.kind,
  rec.short_name,
  COALESCE(rec.version, d.release_version, d.last_version) AS version,
  ver.rt_version,
  ver.rt_versions,
  json_array_length(ver.rt_versions) > 1 AS rt_version_mixed,
  d.repo
FROM derived AS d
LEFT JOIN trains_latest AS rec USING (repo, train_issue)
LEFT JOIN versions AS ver USING (repo, train_issue)
