-- helper of v_train_scorecard
-- bool: ok
-- CRAP (#883): a coverage build with crapper's result, coverage figures or none, by the coverage build's own window
-- and branch rules, then the first nightly on main after the release. Its verdict is not asked.
CREATE VIEW _scorecard_crap AS
WITH train_branches AS (
  SELECT repo, pr, any_value(branch) AS branch
  FROM v_cars
  WHERE starts_with(IFNULL(branch, ''), 'train/')
  GROUP BY repo, pr
),
builds AS (
  SELECT
    r.repo,
    r.run_id,
    r.started_at,
    r.branch,
    r.label,
    logical_or(s.kind = 'tool' AND s.status = 'ok') AS ok,
    SUM(if(s.kind = 'rule' AND s.rule = 'crap-over-30', s.count, NULL)) AS over_30
  FROM test_runs_cars AS r
  JOIN static_findings_latest AS s ON s.repo = r.repo AND s.run_id = r.run_id AND s.tool = 'crapper'
  WHERE IFNULL(r.coverage_build, FALSE) AND NOT IFNULL(r.dirty, FALSE) AND IFNULL(r.scope, 'full') = 'full'
  GROUP BY r.repo, r.run_id, r.started_at, r.branch, r.label
),
candidates AS (
  SELECT t.repo, t.train_issue, r.run_id, r.started_at, r.ok, r.over_30, 'own build' AS source, 1 AS tier
  FROM _scorecard_trains AS t
  LEFT JOIN train_branches AS b ON b.repo = t.repo AND b.pr = t.release_pr
  JOIN builds AS r ON r.repo = t.repo
  WHERE r.started_at >= t.started_at
    AND r.started_at <= COALESCE(t.released_at, unixepoch('now', 'subsec'))
    AND (NOT t.released_once OR IFNULL(r.branch, '') != 'main')
    AND (NOT t.released_once OR r.branch = b.branch)
  UNION ALL
  SELECT t.repo, t.train_issue, r.run_id, r.started_at, r.ok, r.over_30, 'nightly on main' AS source, 2 AS tier
  FROM _scorecard_trains AS t
  JOIN builds AS r ON r.repo = t.repo
  WHERE t.released_at IS NOT NULL AND r.label = 'coverage-daily' AND r.branch = 'main' AND r.started_at >= t.released_at
)
SELECT
  repo,
  train_issue,
  newest(run_id, -tier, if(tier = 1, started_at, -started_at)) AS run_id,
  newest(started_at, -tier, if(tier = 1, started_at, -started_at)) AS started_at,
  newest(ok, -tier, if(tier = 1, started_at, -started_at)) AS ok,
  newest(over_30, -tier, if(tier = 1, started_at, -started_at)) AS over_30,
  newest(source, -tier, if(tier = 1, started_at, -started_at)) AS source
FROM candidates
GROUP BY repo, train_issue
