-- twin of quality/views/v_railgun_trains.sql eead1e12995f
CREATE VIEW v_railgun_trains AS
WITH merged AS (
  SELECT *
  FROM v_railgun
  WHERE train_issue IS NOT NULL AND NOT release_pr AND merged_at IS NOT NULL
),
cars AS (
  SELECT * FROM merged WHERE go_at IS NOT NULL
),
overlap AS (
  SELECT repo, train_issue, MAX(running) AS peak_cars
  FROM (
    SELECT a.repo, a.train_issue, a.first_pr, COUNT(*) AS running
    FROM cars AS a
    JOIN cars AS b ON b.repo = a.repo AND b.train_issue = a.train_issue AND b.go_at <= a.go_at AND b.merged_at > a.go_at
    GROUP BY a.repo, a.train_issue, a.first_pr
  )
  GROUP BY repo, train_issue
),
train AS (
  SELECT
    repo,
    train_issue,
    COUNT(*) AS cars_with_go,
    countif(code_add IS NOT NULL) AS cars_with_lines,
    MIN(go_at) AS first_go_at,
    MAX(merged_at) AS last_merged_at,
    if(countif(code_add IS NULL) > 0, NULL, SUM(code_add + tests_add)) AS lines,
    countif(format_only) AS format_cars,
    if(countif(code_add IS NULL) > 0, NULL, SUM(format_add)) AS format_add,
    CAST(MAX(merged_at) - MIN(go_at) AS INTEGER) AS seconds
  FROM cars
  GROUP BY repo, train_issue
),
everyone AS (
  SELECT repo, train_issue, COUNT(*) AS cars FROM merged GROUP BY repo, train_issue
)
SELECT
  e.train_issue,
  e.cars,
  IFNULL(t.cars_with_go, 0) AS cars_with_go,
  IFNULL(t.cars_with_lines, 0) AS cars_with_lines,
  t.first_go_at,
  t.last_merged_at,
  t.seconds / 3600.0 AS hours,
  t.lines,
  if(t.seconds >= 300, t.lines / (t.seconds / 3600.0), NULL) AS speed,
  o.peak_cars,
  IFNULL(t.format_cars, 0) AS format_cars,
  t.format_add,
  e.repo
FROM everyone AS e
LEFT JOIN train AS t USING (repo, train_issue)
LEFT JOIN overlap AS o USING (repo, train_issue)
