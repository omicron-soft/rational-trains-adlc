-- speed: (code + tests added) ÷ hours(first GO → last car merged), the train's wall clock, never a sum of cars' figures;
-- peak_cars: the most cars whose GO → merged overlapped, read beside it (two lanes double the train's figure).
-- Only cars with a GO make the figure, lines and clock alike: a car with none has no known start. Lines NULL, never 0,
-- until every car in the figure has its lines; under 5 minutes, no figure. Format-only commits are in no car's lines.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_railgun_trains` AS
WITH merged AS (
  SELECT *
  FROM `{{project}}.{{dataset}}.v_railgun`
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
    COUNTIF(code_add IS NOT NULL) AS cars_with_lines,
    MIN(go_at) AS first_go_at,
    MAX(merged_at) AS last_merged_at,
    IF(COUNTIF(code_add IS NULL) > 0, NULL, SUM(code_add + tests_add)) AS lines,
    COUNTIF(format_only) AS format_cars,
    IF(COUNTIF(code_add IS NULL) > 0, NULL, SUM(format_add)) AS format_add,
    TIMESTAMP_DIFF(MAX(merged_at), MIN(go_at), SECOND) AS seconds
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
  t.seconds / 3600 AS hours,
  t.lines,
  IF(t.seconds >= 300, t.lines / (t.seconds / 3600), NULL) AS speed,
  o.peak_cars,
  IFNULL(t.format_cars, 0) AS format_cars,
  t.format_add,
  e.repo
FROM everyone AS e
LEFT JOIN train AS t USING (repo, train_issue)
LEFT JOIN overlap AS o USING (repo, train_issue)
