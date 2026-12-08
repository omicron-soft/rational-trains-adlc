-- helper of v_train_scorecard
-- COVERAGE: the newest coverage build started while the train rode, for a train released once ONLY on its own
-- `train/<Version>` branch; its verdict is not asked. The changed lines' coverage is the own build's only.
CREATE VIEW _scorecard_coverage AS
-- Nothing in the store names a train's branch before its release.
WITH train_branches AS (
  SELECT repo, pr, any_value(branch) AS branch
  FROM v_cars
  WHERE starts_with(IFNULL(branch, ''), 'train/')
  GROUP BY repo, pr
)
SELECT
  t.repo,
  t.train_issue,
  newest(r.run_id, r.started_at) AS run_id,
  newest(r.started_at, r.started_at) AS started_at,
  newest(r.coverage_lines_pct, r.started_at) AS lines_pct,
  newest(r.coverage_branches_pct, r.started_at) AS branches_pct,
  newest(r.coverage_changed_lines_pct, r.started_at) AS changed_lines_pct,
  newest(r.coverage_changed_branches_pct, r.started_at) AS changed_branches_pct
FROM _scorecard_trains AS t
LEFT JOIN train_branches AS b ON b.repo = t.repo AND b.pr = t.release_pr
CROSS JOIN test_runs_cars AS r
WHERE r.coverage_lines_pct IS NOT NULL
  AND NOT IFNULL(r.dirty, FALSE)
  AND IFNULL(r.scope, 'full') = 'full'
  AND r.started_at >= t.started_at
  AND r.started_at <= COALESCE(t.released_at, unixepoch('now', 'subsec'))
  -- A train released once: only a build on its own branch, never on `main`; with no branch (b.branch NULL), none.
  AND (NOT t.released_once OR IFNULL(r.branch, '') != 'main')
  AND (NOT t.released_once OR r.branch = b.branch)
  AND r.repo = t.repo
GROUP BY t.repo, t.train_issue
