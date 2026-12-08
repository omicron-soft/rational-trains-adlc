-- twin of quality/views/v_cochange.sql 8d7130b0242d
-- bool: cross_domain
-- array: train_issues
CREATE VIEW v_cochange AS
WITH car_meta AS (
  SELECT repo, IFNULL(car_issue, pr) AS car, MAX(train_issue) AS train_issue, MAX(merged_at) AS merged_at
  FROM cars_latest
  WHERE merged_at IS NOT NULL AND NOT starts_with(IFNULL(branch, ''), 'train/')
  GROUP BY repo, IFNULL(car_issue, pr)
),
car_files AS (
  SELECT DISTINCT l.repo, IFNULL(c.car_issue, l.pr) AS car, l.path
  FROM railgun_lines AS l
  JOIN cars_latest AS c ON c.repo = l.repo AND c.pr = l.pr
  WHERE l.kind = 'diff' AND l.class = 'code' AND IFNULL(l.additions, 0) + IFNULL(l.deletions, 0) > 0
    AND NOT regexp_contains(l.path, '\.generated\.[^/]+$|(^|/)dist/')
    AND c.merged_at IS NOT NULL AND NOT starts_with(IFNULL(c.branch, ''), 'train/')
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
  -- segments: SPLIT(path, '/') as a JSON list; json_quote escapes the path and never writes a '/'.
  SELECT
    n.repo,
    n.path,
    n.cars,
    IFNULL(
      (SELECT seg.value FROM json_each(n.segments) AS seg
       WHERE seg.key < json_array_length(n.segments) - 1
         AND seg.value NOT IN ('rational-trains', 'apps', 'app', 'packages', 'services', 'supabase', 'functions', 'src', 'lib', 'pages', 'shared', 'domain', 'components')
       ORDER BY seg.key LIMIT 1),
      '.') AS domain
  FROM (SELECT repo, path, COUNT(*) AS cars, '[' || replace(json_quote(path), '/', '","') || ']' AS segments FROM kept GROUP BY repo, path) AS n
),
pairs AS (
  SELECT
    a.repo,
    a.path AS file_a,
    b.path AS file_b,
    COUNT(*) AS cochanges,
    COUNT(DISTINCT a.train_issue) AS trains,
    json_group_array(DISTINCT a.train_issue ORDER BY a.train_issue) FILTER (WHERE a.train_issue IS NOT NULL) AS train_issues,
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
  ROUND(CAST(d.cochanges AS REAL) / (fa.cars + fb.cars - d.cochanges), 4) AS jaccard,
  d.trains,
  d.train_issues,
  d.last_merged_at,
  d.repo
FROM pairs AS d
JOIN per_file AS fa ON fa.repo = d.repo AND fa.path = d.file_a
JOIN per_file AS fb ON fb.repo = d.repo AND fb.path = d.file_b
