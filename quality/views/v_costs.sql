-- unknown_parts counts the reviews or runs with no cost: their row's sum is the known part only.
-- billing_export: the bill is in złoty, each amount divided by its row's currency_conversion_rate; no per-train line.
-- #1986: RT_BILLING_EXPORT's table; with none, or one not read, a row of today names why and no cost is 0.
-- review: a train-level review is its recorded train's; one that read no PR (pr NULL) is its train's alone, dated by its run.
-- A grill or an ad-hoc review (rt#292) is counted with no car, its train's if it has one, and dated by its run.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_costs` AS
SELECT
  DATE(usage_start_time, '{{time_zone}}') AS day,
  CAST(NULL AS INT64) AS train_issue,
  'billing_export' AS source,
  service.description AS item,
  SUM(cost / currency_conversion_rate) AS cost_usd,
  SUM(IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) AS c), 0) / currency_conversion_rate) AS credits_usd,
  SUM((cost + IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) AS c), 0)) / currency_conversion_rate) AS net_usd,
  0 AS unknown_parts,
  -- The project's bill is every deployment's: no repository, a total.
  CAST(NULL AS STRING) AS repo
FROM {{billing_export}}
WHERE usage_start_time >= TIMESTAMP('2026-10-01')
  AND project.id = '{{project}}'
GROUP BY day, item
HAVING cost_usd != 0
UNION ALL
SELECT CURRENT_DATE('{{time_zone}}'), CAST(NULL AS INT64), 'billing_export', CONCAT('not read: ', why), CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64), 1, CAST(NULL AS STRING)
FROM UNNEST([{{billing_unread}}]) AS why
WHERE why IS NOT NULL
UNION ALL
SELECT
  DATE(IF(r.pr IS NULL, r.train_run_at, c.opened_at), '{{time_zone}}'),
  COALESCE(r.train_issue, c.train_issue),
  'review',
  CONCAT(INITCAP(r.reviewer), ' (', IFNULL(r.billing, 'unknown'), IF(IFNULL(r.fallback, FALSE), ', fallback', ''), ')'),
  SUM(r.cost_usd),
  CAST(NULL AS FLOAT64),
  CAST(NULL AS FLOAT64),
  COUNTIF(r.cost_usd IS NULL),
  r.repo
FROM `{{project}}.{{dataset}}.review_runs_latest` AS r
LEFT JOIN `{{project}}.{{dataset}}.cars_latest` AS c ON c.repo = r.repo AND c.pr = r.pr
WHERE c.pr IS NOT NULL OR (r.pr IS NULL AND r.train_issue IS NOT NULL) OR r.source IN ('grill', 'review')
GROUP BY 1, 2, 4, r.repo
UNION ALL
SELECT
  DATE(t.started_at, '{{time_zone}}'),
  c.train_issue,
  'test_runs',
  'Cloud Build (test runs, catalogue rate)',
  SUM(t.cost_usd),
  CAST(NULL AS FLOAT64),
  CAST(NULL AS FLOAT64),
  COUNTIF(t.cost_usd IS NULL),
  t.repo
FROM `{{project}}.{{dataset}}.test_runs_cars` AS t
JOIN `{{project}}.{{dataset}}.cars_latest` AS c ON c.repo = t.repo AND c.pr = t.car_pr
WHERE NOT IFNULL(t.dirty, FALSE)
GROUP BY 1, 2, t.repo
