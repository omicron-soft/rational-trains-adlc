-- helper of v_train_scorecard
-- No own build: the nightly on main nearest AFTER the release.
CREATE VIEW _scorecard_nightly AS
SELECT
  t.repo,
  t.train_issue,
  oldest(r.run_id, r.started_at) AS run_id,
  oldest(r.started_at, r.started_at) AS started_at,
  oldest(r.coverage_lines_pct, r.started_at) AS lines_pct,
  oldest(r.coverage_branches_pct, r.started_at) AS branches_pct
FROM _scorecard_trains AS t
CROSS JOIN test_runs_cars AS r
WHERE t.released_at IS NOT NULL
  AND r.coverage_lines_pct IS NOT NULL
  AND NOT IFNULL(r.dirty, FALSE)
  AND r.label = 'coverage-daily'
  AND r.branch = 'main'
  AND r.started_at >= t.released_at
  AND IFNULL(r.scope, 'full') = 'full'
  AND r.repo = t.repo
GROUP BY t.repo, t.train_issue
