-- estimate_usd: our cloud reviews at review.mjs's prices; billed_usd: Vertex AI's Gemini SKUs before credits (local runs too).
-- final: the day is 2+ days old; the export lags and revises a day for a couple of days, so a younger bill is partial.
-- bill_not_read (#1986): why no bill is read, RT_BILLING_EXPORT none or not read; then billed_usd is unknown, never 0.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_gemini_reconcile` AS
WITH runs AS (
  SELECT
    DATE(finished_at, '{{time_zone}}') AS day,
    COUNT(*) AS runs,
    SUM(cost_usd) AS estimate_usd,
    COUNTIF(cost_usd IS NULL) AS unknown_runs
  FROM `{{project}}.{{dataset}}.gemini_runs_latest`
  GROUP BY day
),
billed AS (
  SELECT
    DATE(usage_start_time, '{{time_zone}}') AS day,
    SUM(cost / currency_conversion_rate) AS billed_usd,
    MAX(export_time) AS exported_at
  FROM {{billing_export}}
  WHERE usage_start_time >= TIMESTAMP('2026-10-01')
    AND project.id = '{{project}}'
    AND service.description = 'Vertex AI'
    AND STARTS_WITH(sku.description, 'Gemini')
  GROUP BY day
)
SELECT
  day,
  IFNULL(runs.runs, 0) AS runs,
  runs.estimate_usd,
  IFNULL(runs.unknown_runs, 0) AS unknown_runs,
  billed.billed_usd,
  billed.exported_at,
  DATE_DIFF(CURRENT_DATE('{{time_zone}}'), day, DAY) >= 2 AS final,
  {{billing_unread}} AS bill_not_read
FROM runs
FULL OUTER JOIN billed USING (day)
