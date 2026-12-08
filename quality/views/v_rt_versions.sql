-- Each car (its issue; a PR with no issue its own) counts once, under its newest PR's v_cars.rt_version; a train under
-- v_trains.rt_version. A release PR is its train's, never a car's. No data: NULL, never 0; a count of nothing is 0.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_rt_versions` AS
WITH stamped AS (
  SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.car_events`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.cars`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.test_runs`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.review_runs`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.findings`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.gate_runs`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.train_events`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.trains`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.car_costs`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.manual_steps`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.probe_runs`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.gemini_runs`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.e2e_runs`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.sweep_runs`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.test_files`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.coverage_dirs`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.static_findings`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.usage_reads`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.car_commits`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.car_diffs`
  UNION ALL SELECT repo, rt_version, recorded_at FROM `{{project}}.{{dataset}}.main_commits`
),
written AS (
  SELECT COALESCE(repo, '{{repo}}') AS repo, rt_version, MIN(recorded_at) AS first_row_at, MAX(recorded_at) AS last_row_at
  FROM stamped
  WHERE rt_version IS NOT NULL
  GROUP BY COALESCE(repo, '{{repo}}'), rt_version
),
-- Released: the first train release whose rt_versions end on it: that release runs its tests on the new tree.
released AS (
  SELECT repo, rt_version, MIN(merged_at) AS released_at
  FROM (
    SELECT repo, merged_at, rt_versions[SAFE_ORDINAL(ARRAY_LENGTH(rt_versions))] AS rt_version
    FROM `{{project}}.{{dataset}}.v_cars`
    WHERE STARTS_WITH(IFNULL(branch, ''), 'train/') AND merged_at IS NOT NULL
  )
  WHERE rt_version IS NOT NULL
  GROUP BY repo, rt_version
),
cars AS (
  SELECT
    repo,
    IFNULL(car_issue, -pr) AS car_key,
    ARRAY_AGG(rt_version IGNORE NULLS ORDER BY opened_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS rt_version,
    ARRAY_AGG(pr) AS prs,
    SUM(rounds) AS rounds
  FROM `{{project}}.{{dataset}}.v_cars`
  WHERE NOT STARTS_WITH(IFNULL(branch, ''), 'train/')
  GROUP BY repo, car_key
),
prs AS (
  SELECT c.repo, c.car_key, c.rt_version, pr
  FROM cars AS c, UNNEST(c.prs) AS pr
  WHERE c.rt_version IS NOT NULL
),
-- The kept findings as each review's newest write has them (review_runs_facts' rule), never a rewrite's leftovers.
real AS (
  SELECT p.repo, p.car_key, COUNTIF(f.verdict = 'real' AND f.severity IN ('P0', 'P1', 'P2')) AS real_p1_p2
  FROM prs AS p
  JOIN `{{project}}.{{dataset}}.review_runs_latest` AS r ON r.repo = p.repo AND r.pr = p.pr AND r.round IS NOT NULL
  JOIN `{{project}}.{{dataset}}.findings_latest` AS f ON f.repo = r.repo AND f.pr = r.pr AND f.head = r.head AND f.reviewer = r.reviewer
    AND f.kind = 'kept' AND f.recorded_at >= r.recorded_at
  GROUP BY p.repo, p.car_key
),
car_figures AS (
  SELECT
    c.repo,
    c.rt_version,
    COUNT(*) AS cars,
    AVG(c.rounds) AS rounds_per_car,
    -- Over cars with a round on record: one with no real finding is 0, one never reviewed is in neither.
    SAFE_DIVIDE(SUM(IF(c.rounds IS NULL, NULL, IFNULL(r.real_p1_p2, 0))), COUNTIF(c.rounds IS NOT NULL)) AS real_p1_p2_per_car,
    -- Only cars whose every cost part is known: a short total would pull the average down unmarked.
    AVG(IF(k.unknown_parts = 0, k.total_usd, NULL)) AS cost_per_car_usd,
    COUNT(IF(k.unknown_parts = 0, k.total_usd, NULL)) AS cost_cars
  FROM cars AS c
  LEFT JOIN real AS r USING (repo, car_key)
  LEFT JOIN `{{project}}.{{dataset}}.v_cost_per_car` AS k ON k.repo = c.repo AND IFNULL(k.car_issue, -k.prs[OFFSET(0)]) = c.car_key
  WHERE c.rt_version IS NOT NULL
  GROUP BY c.repo, c.rt_version
),
runs AS (
  SELECT p.repo, p.rt_version, COUNT(*) AS test_runs, COUNTIF(t.verdict = 'FAILED') AS failed_runs
  FROM prs AS p
  JOIN `{{project}}.{{dataset}}.test_runs_cars` AS t ON t.repo = p.repo AND t.car_pr = p.pr
  WHERE NOT IFNULL(t.coverage_build, FALSE) AND NOT IFNULL(t.dirty, FALSE)
  GROUP BY p.repo, p.rt_version
),
-- H1 only: never one median over two horizons.
railgun AS (
  SELECT
    c.repo,
    c.rt_version,
    COUNT(g.rg_net) AS railgun_cars,
    APPROX_QUANTILES(g.rg_net, 2)[SAFE_OFFSET(1)] AS median_rg_net,
    APPROX_QUANTILES(g.rg_gross, 2)[SAFE_OFFSET(1)] AS median_rg_gross
  FROM cars AS c
  JOIN `{{project}}.{{dataset}}.v_railgun` AS g ON g.repo = c.repo AND IFNULL(g.car_issue, -g.first_pr) = c.car_key
  WHERE c.rt_version IS NOT NULL AND g.horizon = 'H1' AND NOT g.release_pr
  GROUP BY c.repo, c.rt_version
),
trains AS (
  SELECT
    repo,
    rt_version,
    COUNT(*) AS trains,
    APPROX_QUANTILES(dev_time_min, 2)[SAFE_OFFSET(1)] AS median_train_dev_time_min,
    APPROX_QUANTILES(median_release_time_min, 2)[SAFE_OFFSET(1)] AS median_train_release_time_min
  FROM `{{project}}.{{dataset}}.v_trains`
  WHERE rt_version IS NOT NULL
  GROUP BY repo, rt_version
)
SELECT
  w.rt_version,
  rel.released_at,
  w.first_row_at,
  w.last_row_at,
  IFNULL(t.trains, 0) AS trains,
  IFNULL(c.cars, 0) AS cars,
  c.rounds_per_car,
  t.median_train_dev_time_min,
  t.median_train_release_time_min,
  c.cost_per_car_usd,
  IFNULL(c.cost_cars, 0) AS cost_cars,
  c.real_p1_p2_per_car,
  IFNULL(g.railgun_cars, 0) AS railgun_cars,
  g.median_rg_net,
  g.median_rg_gross,
  IFNULL(u.test_runs, 0) AS test_runs,
  SAFE_DIVIDE(u.failed_runs, u.test_runs) AS failed_run_share,
  w.repo
FROM written AS w
LEFT JOIN released AS rel USING (repo, rt_version)
LEFT JOIN trains AS t USING (repo, rt_version)
LEFT JOIN car_figures AS c USING (repo, rt_version)
LEFT JOIN railgun AS g USING (repo, rt_version)
LEFT JOIN runs AS u USING (repo, rt_version)
