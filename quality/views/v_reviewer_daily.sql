-- The day is the day the review LANDED, in RT_TIME_ZONE (review_runs_facts has the rule); a day with no review has no row.
-- Counts and costs add up across rows; quotients do not: over several days, divide the sums.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_reviewer_daily` AS
SELECT
  day,
  reviewer,
  model,
  -- reviewer-figures: the same lines in v_reviewer_stats and v_reviewer_daily
  CONCAT(reviewer, ' · ', IFNULL(model, 'model not recorded')) AS series,
  STRING_AGG(DISTINCT effort, ', ' ORDER BY effort) AS effort,
  COUNTIF(model_unrecorded) AS model_unrecorded,
  -- A failed run (#736) is no review: counted apart, its cost kept.
  COUNT(DISTINCT IF(failed IS NULL, pr, NULL)) AS cars,
  COUNTIF(failed IS NULL) AS reviews,
  COUNTIF(failed IS NOT NULL) AS failed_runs,
  SUM(kept) AS kept,
  SUM(verified_real) AS verified_real,
  SUM(verified_false) AS verified_false,
  -- Reviews whose verdicts are not in the store: in kept, nothing in real, false or unique (the known part only).
  COUNTIF(verified_real IS NULL) AS verdicts_unknown,
  SUM(design) AS design,
  SUM(pending) AS pending,
  SAFE_DIVIDE(SUM(verified_real), SUM(verified_real) + SUM(verified_false)) AS precision,
  SUM(real_critical) AS real_critical,
  SUM(same_place) AS same_place,
  SUM(unique_real) AS unique_real,
  SUM(unique_real_critical) AS unique_real_critical,
  SUM(unique_real_p1) AS unique_real_p1,
  SUM(unique_real_p2) AS unique_real_p2,
  SUM(unique_real_alone) AS unique_real_alone,
  SUM(unique_unknown) AS unique_unknown,
  SUM(dropped) AS dropped_by_gate,
  SAFE_DIVIDE(SUM(IF(failed IS NULL, changed_read, NULL)), SUM(IF(failed IS NULL, changed_files, NULL))) AS changed_files_read_share,
  SUM(seconds) / 60 AS review_minutes,
  SUM(cost_usd) AS cost_usd,
  COUNTIF(cost_usd IS NULL) AS cost_unknown,
  COUNTIF(failed_no_usage) AS cost_failed,
  -- A review with no cost, or no verdicts in the store, is left out of both halves of a quotient.
  SAFE_DIVIDE(SUM(IF(verified_real IS NULL, NULL, cost_usd)), SUM(IF(cost_usd IS NULL, NULL, verified_real))) AS cost_per_real,
  SAFE_DIVIDE(SUM(IF(verified_real IS NULL, NULL, cost_usd)), SUM(IF(cost_usd IS NULL, NULL, unique_real_p1))) AS cost_per_unique_p1,
  SAFE_DIVIDE(SUM(IF(verified_real IS NULL, NULL, cost_usd)), SUM(IF(cost_usd IS NULL, NULL, unique_real_p2))) AS cost_per_unique_p2,
  SUM(cost_effective_usd) AS cost_effective_usd,
  STRING_AGG(DISTINCT discount, ', ' ORDER BY discount) AS discount,
  MIN(discount_until) AS discount_until,
  -- Each billing the series ran on, and its cost split by them: a plan's runs and a key's are never one figure (rt#292).
  STRING_AGG(DISTINCT billing, ', ' ORDER BY billing) AS billing,
  SUM(IF(billing = 'platform key', cost_usd, NULL)) AS cost_platform_key_usd,
  SUM(IF(billing = 'subscription', cost_usd, NULL)) AS cost_subscription_usd,
  SUM(IF(billing = 'credits', cost_usd, NULL)) AS cost_credits_usd,
  COUNTIF(fallback) AS fallbacks,
  COUNTIF(late) AS late_landings,
  -- reviewer-figures end
  repo
FROM `{{project}}.{{dataset}}.review_runs_facts`
GROUP BY repo, day, reviewer, model
