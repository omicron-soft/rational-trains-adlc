-- helper of v_train_scorecard
-- bool: watched, open, counted
-- Availability is measured only where the probe watched the window: a run in the 15 minutes up to the release, and its
-- gaps in the 7 days (as v_incidents', the window's end counted as the run after its last) at most 1% of them.
CREATE VIEW _scorecard_probe_window AS
WITH probe_moments AS (
  SELECT DISTINCT t.repo, t.train_issue, t.released_at, p.recorded_at
  FROM _scorecard_trains AS t
  JOIN probe_runs_latest AS p
    ON p.repo = t.repo AND p.recorded_at >= t.released_at - 15 * 60 AND p.recorded_at < t.released_at + 7 * 86400
)
SELECT
  repo,
  train_issue,
  runs > 0 AND watched_from_release AS watched,
  open,
  runs > 0 AND watched_from_release AND (open OR unwatched_s <= 7 * 86400 / 100.0) AS counted
FROM (
  SELECT
    repo,
    train_issue,
    countif(recorded_at >= released_at) AS runs,
    MIN(recorded_at) <= released_at AS watched_from_release,
    unixepoch('now', 'subsec') < released_at + 7 * 86400 AS open,
    SUM(if(CAST((next_at - recorded_at) * 1000 AS INTEGER) > 15 * 60 * 1000, max(CAST(next_at - max(recorded_at, released_at) AS INTEGER), 0), 0)) AS unwatched_s
  FROM (
    SELECT *, IFNULL(LEAD(recorded_at) OVER (PARTITION BY repo, train_issue ORDER BY recorded_at), released_at + 7 * 86400) AS next_at
    FROM probe_moments
  )
  GROUP BY repo, train_issue, released_at
)
