-- THE STATE IS THE FURTHEST REACHED, NEVER THE NEWEST ROW (draft < ready < running < arrived < closed), so a stale write
-- cannot move a train back. The one way back is a `forced` row: the state is then the furthest since the newest one.
-- journal.mjs trainState says the same; check-views.mjs holds the two to one fixture.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.trains_latest` AS
WITH ranked AS (
  SELECT
    * REPLACE (COALESCE(repo, '{{repo}}') AS repo),
    CASE state WHEN 'draft' THEN 0 WHEN 'ready' THEN 1 WHEN 'running' THEN 2 WHEN 'arrived' THEN 3 WHEN 'closed' THEN 4 END AS state_rank
  FROM `{{project}}.{{dataset}}.trains`
),
epoch AS (
  SELECT repo, train_issue, MAX(IF(IFNULL(forced, FALSE), recorded_at, NULL)) AS forced_at
  FROM ranked
  WHERE state_rank IS NOT NULL
  GROUP BY repo, train_issue
),
reached AS (
  SELECT
    r.repo,
    r.train_issue,
    e.forced_at,
    MAX(r.state_rank) AS state_rank
  FROM ranked AS r
  JOIN epoch AS e USING (repo, train_issue)
  WHERE r.state_rank IS NOT NULL AND (e.forced_at IS NULL OR r.recorded_at >= e.forced_at)
  GROUP BY r.repo, r.train_issue, e.forced_at
),
state_at AS (
  SELECT x.repo, x.train_issue, MIN(r.recorded_at) AS state_at
  FROM reached AS x
  JOIN ranked AS r ON r.repo = x.repo AND r.train_issue = x.train_issue AND r.state_rank = x.state_rank AND (x.forced_at IS NULL OR r.recorded_at >= x.forced_at)
  GROUP BY x.repo, x.train_issue
),
described AS (
  SELECT
    repo,
    train_issue,
    ARRAY_AGG(kind IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS kind,
    ARRAY_AGG(short_name IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS short_name,
    ARRAY_AGG(version IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS version,
    MIN(recorded_at) AS first_recorded_at,
    MAX(recorded_at) AS last_recorded_at,
    COUNT(*) AS rows_written
  FROM ranked
  GROUP BY repo, train_issue
)
SELECT
  d.train_issue,
  CASE x.state_rank WHEN 0 THEN 'draft' WHEN 1 THEN 'ready' WHEN 2 THEN 'running' WHEN 3 THEN 'arrived' WHEN 4 THEN 'closed' END AS state,
  x.state_rank,
  s.state_at,
  x.forced_at,
  d.kind,
  d.short_name,
  d.version,
  d.first_recorded_at,
  d.last_recorded_at,
  d.rows_written,
  d.repo
FROM described AS d
LEFT JOIN reached AS x USING (repo, train_issue)
LEFT JOIN state_at AS s USING (repo, train_issue)
