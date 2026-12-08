-- twin of quality/views/v_reviewer_stats.sql 2cc668be719e
CREATE VIEW v_reviewer_stats AS
WITH facts AS (
  -- SQLite takes DISTINCT in a one-argument aggregate only: the first row of each value stands for it.
  SELECT
    *,
    ROW_NUMBER() OVER (PARTITION BY repo, train_issue, reviewer, model, effort) AS effort_n,
    ROW_NUMBER() OVER (PARTITION BY repo, train_issue, reviewer, model, discount) AS discount_n,
    ROW_NUMBER() OVER (PARTITION BY repo, train_issue, reviewer, model, billing) AS billing_n
  FROM review_runs_facts
)
SELECT
  train_issue,
  reviewer,
  model,
  MIN(car_opened_at) AS first_car_opened_at,
  reviewer || ' · ' || IFNULL(model, 'model not recorded') AS series,
  string_agg(if(effort_n = 1, effort, NULL), ', ' ORDER BY effort) AS effort,
  countif(model_unrecorded) AS model_unrecorded,
  COUNT(DISTINCT if(failed IS NULL, pr, NULL)) AS cars,
  countif(failed IS NULL) AS reviews,
  countif(failed IS NOT NULL) AS failed_runs,
  SUM(kept) AS kept,
  SUM(verified_real) AS verified_real,
  SUM(verified_false) AS verified_false,
  countif(verified_real IS NULL) AS verdicts_unknown,
  SUM(design) AS design,
  SUM(pending) AS pending,
  safe_divide(SUM(verified_real), SUM(verified_real) + SUM(verified_false)) AS precision,
  SUM(real_critical) AS real_critical,
  SUM(same_place) AS same_place,
  SUM(unique_real) AS unique_real,
  SUM(unique_real_critical) AS unique_real_critical,
  SUM(unique_real_p1) AS unique_real_p1,
  SUM(unique_real_p2) AS unique_real_p2,
  SUM(unique_real_alone) AS unique_real_alone,
  SUM(unique_unknown) AS unique_unknown,
  SUM(dropped) AS dropped_by_gate,
  safe_divide(SUM(if(failed IS NULL, changed_read, NULL)), SUM(if(failed IS NULL, changed_files, NULL))) AS changed_files_read_share,
  SUM(seconds) / 60.0 AS review_minutes,
  SUM(cost_usd) AS cost_usd,
  countif(cost_usd IS NULL) AS cost_unknown,
  countif(failed_no_usage) AS cost_failed,
  safe_divide(SUM(if(verified_real IS NULL, NULL, cost_usd)), SUM(if(cost_usd IS NULL, NULL, verified_real))) AS cost_per_real,
  safe_divide(SUM(if(verified_real IS NULL, NULL, cost_usd)), SUM(if(cost_usd IS NULL, NULL, unique_real_p1))) AS cost_per_unique_p1,
  safe_divide(SUM(if(verified_real IS NULL, NULL, cost_usd)), SUM(if(cost_usd IS NULL, NULL, unique_real_p2))) AS cost_per_unique_p2,
  SUM(cost_effective_usd) AS cost_effective_usd,
  string_agg(if(discount_n = 1, discount, NULL), ', ' ORDER BY discount) AS discount,
  MIN(discount_until) AS discount_until,
  string_agg(if(billing_n = 1, billing, NULL), ', ' ORDER BY billing) AS billing,
  SUM(if(billing = 'platform key', cost_usd, NULL)) AS cost_platform_key_usd,
  SUM(if(billing = 'subscription', cost_usd, NULL)) AS cost_subscription_usd,
  SUM(if(billing = 'credits', cost_usd, NULL)) AS cost_credits_usd,
  countif(fallback) AS fallbacks,
  countif(late) AS late_landings,
  repo
FROM facts
GROUP BY repo, train_issue, reviewer, model
