-- A run before its PR existed takes its branch's newest PR, as car_events_latest does: one run is one car's.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.test_runs_cars` AS
WITH branches AS (
  SELECT repo, branch, ARRAY_AGG(pr ORDER BY opened_at DESC LIMIT 1)[OFFSET(0)] AS pr
  FROM `{{project}}.{{dataset}}.cars_latest`
  WHERE branch IS NOT NULL
  GROUP BY repo, branch
)
SELECT t.*, COALESCE(t.pr, b.pr) AS car_pr
FROM `{{project}}.{{dataset}}.test_runs_latest` AS t
LEFT JOIN branches AS b
  ON t.pr IS NULL AND b.repo = t.repo AND b.branch = t.branch
