-- twin of quality/views/test_runs_cars.sql df69c94ca420
-- bool: dirty, from_summary, coverage_build, survey, reviewer_lane_present, runner_lane_present, typing_failed
-- array: failed_gates
CREATE VIEW test_runs_cars AS
WITH branches AS (
  SELECT repo, branch, newest(pr, opened_at) AS pr
  FROM cars_latest
  WHERE branch IS NOT NULL
  GROUP BY repo, branch
)
SELECT t.*, COALESCE(t.pr, b.pr) AS car_pr
FROM test_runs_latest AS t
LEFT JOIN branches AS b
  ON t.pr IS NULL AND b.repo = t.repo AND b.branch = t.branch
