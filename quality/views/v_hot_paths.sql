-- Telemetry, never a gate: code files (as v_cochange) that 3+ distinct trains of the repository's last 10 touched.
-- A sweep touches a file once per train, so no size limit applies here.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_hot_paths` AS
WITH merged AS (
  SELECT *
  FROM `{{project}}.{{dataset}}.cars_latest`
  WHERE train_issue IS NOT NULL AND merged_at IS NOT NULL AND NOT STARTS_WITH(IFNULL(branch, ''), 'train/')
),
recent AS (
  SELECT repo, train_issue
  FROM (
    SELECT repo, train_issue, ROW_NUMBER() OVER (PARTITION BY repo ORDER BY MAX(merged_at) DESC, train_issue DESC) AS rn
    FROM merged
    GROUP BY repo, train_issue
  )
  WHERE rn <= 10
)
SELECT
  l.path,
  COUNT(DISTINCT c.train_issue) AS trains,
  COUNT(DISTINCT IFNULL(c.car_issue, c.pr)) AS cars,
  SUM(l.additions) AS additions,
  SUM(l.deletions) AS deletions,
  ARRAY_AGG(DISTINCT c.train_issue ORDER BY c.train_issue) AS train_issues,
  MAX(c.merged_at) AS last_merged_at,
  l.repo
FROM `{{project}}.{{dataset}}.railgun_lines` AS l
JOIN merged AS c ON c.repo = l.repo AND c.pr = l.pr
JOIN recent AS r ON r.repo = c.repo AND r.train_issue = c.train_issue
WHERE l.kind = 'diff' AND l.class = 'code' AND IFNULL(l.additions, 0) + IFNULL(l.deletions, 0) > 0
  AND NOT REGEXP_CONTAINS(l.path, r'\.generated\.[^/]+$|(^|/)dist/')
GROUP BY l.repo, l.path
HAVING COUNT(DISTINCT c.train_issue) >= 3
