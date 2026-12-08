-- A car is its issue (a PR with no issue its own). Its release: the PR itself when versioned, else the first train-branch
-- release after it whose car issue is its train. No production: NULL, never 0; medians skip NULLs.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_dora_lead_time` AS
WITH matched AS (
  SELECT c.repo, c.pr, c.car_issue, r.pr AS release_pr, ROW_NUMBER() OVER (PARTITION BY c.repo, c.pr ORDER BY r.merged_at) AS rn
  FROM `{{project}}.{{dataset}}.cars_latest` AS c
  JOIN `{{project}}.{{dataset}}.v_dora_deploys` AS r
    ON r.repo = c.repo
    AND (r.pr = c.pr OR (c.version IS NULL AND r.car_issue = c.train_issue AND STARTS_WITH(IFNULL(r.branch, ''), 'train/') AND r.merged_at >= c.merged_at))
  WHERE c.merged_at IS NOT NULL AND NOT STARTS_WITH(IFNULL(c.branch, ''), 'train/')
),
-- Aggregated per PR BEFORE the car's join, so neither multiplies the other.
moments AS (
  SELECT repo, pr, MIN(committed_at) AS first_commit_at, CAST(NULL AS TIMESTAMP) AS issue_opened_at
  FROM `{{project}}.{{dataset}}.car_commits_latest` WHERE path IS NULL GROUP BY repo, pr
  UNION ALL
  SELECT repo, pr, NULL, MIN(ts) FROM `{{project}}.{{dataset}}.car_events_latest` WHERE stage = 'issue_opened' AND pr IS NOT NULL GROUP BY repo, pr
),
timed AS (
  SELECT
    m.repo, m.car_issue, m.release_pr, ANY_VALUE(r.version) AS version, ANY_VALUE(r.kind) AS kind, ANY_VALUE(r.production_at) AS production_at,
    ANY_VALUE(r.week) AS week, ARRAY_AGG(DISTINCT m.pr ORDER BY m.pr) AS prs,
    TIMESTAMP_DIFF(ANY_VALUE(r.production_at), MIN(x.first_commit_at), SECOND) / 3600 AS commit_to_production_h,
    TIMESTAMP_DIFF(ANY_VALUE(r.production_at), MIN(x.issue_opened_at), SECOND) / 3600 AS issue_to_production_h
  FROM matched AS m
  JOIN `{{project}}.{{dataset}}.v_dora_deploys` AS r ON r.repo = m.repo AND r.pr = m.release_pr
  LEFT JOIN moments AS x ON x.repo = m.repo AND x.pr = m.pr
  WHERE m.rn = 1
  GROUP BY m.repo, m.car_issue, IF(m.car_issue IS NULL, m.pr, NULL), m.release_pr
)
SELECT
  *,
  PERCENTILE_CONT(commit_to_production_h, 0.5) OVER (PARTITION BY repo, release_pr) AS release_median_commit_h,
  PERCENTILE_CONT(issue_to_production_h, 0.5) OVER (PARTITION BY repo, release_pr) AS release_median_issue_h,
  PERCENTILE_CONT(commit_to_production_h, 0.5) OVER (PARTITION BY repo, week) AS week_median_commit_h,
  PERCENTILE_CONT(issue_to_production_h, 0.5) OVER (PARTITION BY repo, week) AS week_median_issue_h
FROM timed
