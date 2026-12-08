-- helper of v_train_scorecard
-- THE TRAIN'S RUN: the newest PASSED run, no coverage build, no uncommitted changes, of (1) its release PR, else (2)
-- with no release in the store, a release-queue run of a car THAT MERGED, never a car's own run. THE SECOND IS NOT A
-- FALLBACK FOR THE FIRST: a release in the store whose run is not has no run, and no static figure.
CREATE VIEW _scorecard_train_run AS
-- Of any test scope: an affected run narrows Vitest alone; its static stage and typed share are the whole tree's.
WITH runs AS (
  SELECT repo, run_id, car_pr, label, started_at, type_checked_pct
  FROM test_runs_cars
  WHERE verdict = 'PASSED' AND NOT IFNULL(coverage_build, FALSE) AND NOT IFNULL(dirty, FALSE) AND car_pr IS NOT NULL
),
train_runs AS (
  SELECT t.repo, t.train_issue, r.run_id, r.started_at, r.type_checked_pct, 'release' AS run_of, 1 AS tier
  FROM _scorecard_trains AS t
  JOIN runs AS r ON r.car_pr = t.release_pr AND r.repo = t.repo
  UNION ALL
  -- Only with no release in the store: a car's queue run is an earlier tree than the one released.
  SELECT c.repo, c.train_issue, r.run_id, r.started_at, r.type_checked_pct, 'queue' AS run_of, 2 AS tier
  FROM _scorecard_cars AS c
  JOIN _scorecard_trains AS t USING (repo, train_issue)
  JOIN runs AS r ON r.repo = c.repo AND r.car_pr = c.pr
  WHERE r.label = 'release-queue' AND c.state = 'MERGED' AND t.release_pr IS NULL
)
SELECT
  repo,
  train_issue,
  newest(run_id, -tier, started_at) AS run_id,
  newest(started_at, -tier, started_at) AS started_at,
  newest(run_of, -tier, started_at) AS run_of,
  newest(type_checked_pct, -tier, started_at) AS type_checked_pct
FROM train_runs
GROUP BY repo, train_issue
