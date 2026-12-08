-- Telemetry, never a gate. A car is its issue (a PR of no car its own); a release PR is never a car. A file: `code` by
-- railgun_lines, not generated, a line written. Only cars of at most 15 files count: a sweep would pair everything.
-- jaccard: cochanges / (cars_a + cars_b - cochanges). domain: a file's first folder that is not structure, else '.'.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_cochange` AS
WITH car_meta AS (
  SELECT repo, IFNULL(car_issue, pr) AS car, MAX(train_issue) AS train_issue, MAX(merged_at) AS merged_at
  FROM `{{project}}.{{dataset}}.cars_latest`
  WHERE merged_at IS NOT NULL AND NOT STARTS_WITH(IFNULL(branch, ''), 'train/')
  GROUP BY repo, car
),
car_files AS (
  SELECT DISTINCT l.repo, IFNULL(c.car_issue, l.pr) AS car, l.path
  FROM `{{project}}.{{dataset}}.railgun_lines` AS l
  JOIN `{{project}}.{{dataset}}.cars_latest` AS c ON c.repo = l.repo AND c.pr = l.pr
  WHERE l.kind = 'diff' AND l.class = 'code' AND IFNULL(l.additions, 0) + IFNULL(l.deletions, 0) > 0
    AND NOT REGEXP_CONTAINS(l.path, r'\.generated\.[^/]+$|(^|/)dist/')
    AND c.merged_at IS NOT NULL AND NOT STARTS_WITH(IFNULL(c.branch, ''), 'train/')
),
small AS (
  SELECT repo, car FROM car_files GROUP BY repo, car HAVING COUNT(*) <= 15
),
kept AS (
  SELECT f.repo, f.car, f.path, m.train_issue, m.merged_at
  FROM car_files AS f
  JOIN small AS s ON s.repo = f.repo AND s.car = f.car
  JOIN car_meta AS m ON m.repo = f.repo AND m.car = f.car
),
per_file AS (
  -- DOMAIN_SKIP: the folders that are structure, not a domain.
  SELECT
    n.*,
    IFNULL(
      (SELECT seg FROM UNNEST(SPLIT(n.path, '/')) AS seg WITH OFFSET i
       WHERE i < ARRAY_LENGTH(SPLIT(n.path, '/')) - 1
         AND seg NOT IN ('rational-trains', 'apps', 'app', 'packages', 'services', 'supabase', 'functions', 'src', 'lib', 'pages', 'shared', 'domain', 'components')
       ORDER BY i LIMIT 1),
      '.') AS domain
  FROM (SELECT repo, path, COUNT(*) AS cars FROM kept GROUP BY repo, path) AS n
),
pairs AS (
  SELECT
    a.repo,
    a.path AS file_a,
    b.path AS file_b,
    COUNT(*) AS cochanges,
    COUNT(DISTINCT a.train_issue) AS trains,
    ARRAY_AGG(DISTINCT a.train_issue IGNORE NULLS ORDER BY a.train_issue) AS train_issues,
    MAX(a.merged_at) AS last_merged_at
  FROM kept AS a
  JOIN kept AS b ON b.repo = a.repo AND b.car = a.car AND a.path < b.path
  GROUP BY a.repo, a.path, b.path
  HAVING COUNT(*) >= 3
)
SELECT
  d.file_a,
  d.file_b,
  fa.domain AS domain_a,
  fb.domain AS domain_b,
  fa.domain != fb.domain AS cross_domain,
  d.cochanges,
  fa.cars AS cars_a,
  fb.cars AS cars_b,
  ROUND(d.cochanges / (fa.cars + fb.cars - d.cochanges), 4) AS jaccard,
  d.trains,
  d.train_issues,
  d.last_merged_at,
  d.repo
FROM pairs AS d
JOIN per_file AS fa ON fa.repo = d.repo AND fa.path = d.file_a
JOIN per_file AS fb ON fb.repo = d.repo AND fb.path = d.file_b
