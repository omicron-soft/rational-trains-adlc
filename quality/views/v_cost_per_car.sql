-- One row per car issue (a PR with no issue its own); billing_export rows have no car, and a release PR is its train's.
-- Each part is summed per PR BEFORE the car's join, so none multiplies another. No row: NULL, never 0.
-- unknown_parts counts reviews and runs with no cost and each PR with no session cost: a short total is never silent.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_cost_per_car` AS
WITH reviews AS (
  SELECT repo, pr, SUM(cost_usd) AS cost_usd, COUNTIF(cost_usd IS NULL) AS unknown
  FROM `{{project}}.{{dataset}}.review_runs_latest` WHERE pr IS NOT NULL GROUP BY repo, pr
),
tests AS (
  SELECT repo, car_pr AS pr, SUM(cost_usd) AS cost_usd, COUNTIF(cost_usd IS NULL) AS unknown
  FROM `{{project}}.{{dataset}}.test_runs_cars` WHERE car_pr IS NOT NULL AND NOT IFNULL(dirty, FALSE) GROUP BY repo, car_pr
),
cars AS (
  SELECT
    c.repo, c.car_issue, MAX(c.train_issue) AS train_issue, ARRAY_AGG(c.pr ORDER BY c.pr) AS prs,
    SUM(r.cost_usd) AS review_cost_usd, SUM(t.cost_usd) AS test_cost_usd, SUM(s.session_cost_usd) AS session_cost_usd,
    SUM(IFNULL(r.unknown, 0) + IFNULL(t.unknown, 0) + IF(s.session_cost_usd IS NULL, 1, 0)) AS unknown_parts
  FROM `{{project}}.{{dataset}}.cars_latest` AS c
  LEFT JOIN reviews AS r USING (repo, pr)
  LEFT JOIN tests AS t USING (repo, pr)
  LEFT JOIN `{{project}}.{{dataset}}.car_costs_latest` AS s USING (repo, pr)
  WHERE NOT STARTS_WITH(IFNULL(c.branch, ''), 'train/')
  GROUP BY c.repo, c.car_issue, IF(c.car_issue IS NULL, c.pr, NULL)
)
SELECT
  *,
  IF(COALESCE(review_cost_usd, test_cost_usd, session_cost_usd) IS NULL, NULL, IFNULL(review_cost_usd, 0) + IFNULL(test_cost_usd, 0) + IFNULL(session_cost_usd, 0)) AS total_usd
FROM cars
