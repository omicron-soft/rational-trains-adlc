-- The per-review figures both reviewer views only add up, worked out once so the two cannot drift apart.
-- scope: planning (a grill or an ad-hoc review, rt#292), close-out (any other row with no round) or car. reviewer is
-- '<key> close-out', '<key> grill', '<key> ad-hoc' or the key alone; reviewer_key is the key, as the discount reads it.
-- model: a backfilled round from before models were recorded takes its reviewer's one model then (model_unrecorded); any other NULL
-- model is its own series, never folded. day: the day the review LANDED (in RT_TIME_ZONE), else as dated_by names.
-- pr NULL: a train-level review that read no PR; every join on pr is null-safe so its findings still match.
-- unique: verified real, and no OTHER reviewer that read the commit has a kept, not-false finding at the same place
-- (same file, within 15 lines). unique_unknown: real findings with no findings row, so unique_real is then a floor.
-- failed_no_usage: failed with no usage and an empty-answer gate FAIL: cost NULL, but the cause is known (cost_failed).
-- failed (#736): balance, quota or error where the run's own gate says no review happened, NULL for a review, by
-- cloud-reviewer/lib/ladder.mjs failureOf's rule; a failed car run keeps its round, its cost and its tokens.
-- A discount is matched on the reviewer's provider, the key before its harness ('gemini_toolless' takes gemini's).
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.review_runs_facts` AS
WITH runs AS (
  SELECT
    r.*,
    CASE WHEN r.source IN ('grill', 'review') THEN 'planning' WHEN r.round IS NULL THEN 'close-out' ELSE 'car' END AS scope,
    r.model IS NULL AND r.source = 'backfill' AND r.reviewer IN ('sonnet', 'gemini', 'codex') AS model_unrecorded
  FROM `{{project}}.{{dataset}}.review_runs_latest` AS r
),
landed AS (
  SELECT repo, pr, reviewer, head, MAX(ts) AS landed_at
  FROM `{{project}}.{{dataset}}.car_events_latest`
  WHERE stage = 'review_landed' AND reviewer IS NOT NULL AND head IS NOT NULL
  GROUP BY repo, pr, reviewer, head
),
saved AS (
  SELECT repo, pr, head, MAX(ts) AS saved_at
  FROM `{{project}}.{{dataset}}.car_events_latest`
  WHERE stage = 'round_recorded' AND head IS NOT NULL
  GROUP BY repo, pr, head
),
readers AS (
  SELECT repo, pr, head, scope, COUNT(DISTINCT reviewer) AS reviewers
  FROM runs
  GROUP BY repo, pr, head, scope
),
-- A finding older than its review's newest row is from an earlier write (a re-run that found less): not counted. A
-- close-out finding from before #986 has no train_run_at: its run is the one written with it, as review_runs_latest keys it.
kept AS (
  SELECT
    f.repo, f.pr, f.head, f.reviewer, r.train_run_at, f.finding_id, f.severity, IFNULL(f.verdict, 'pending') AS verdict, f.overlap_ids,
    -- Split at the last colon, as the car report's fileOf and lineOf split it.
    REGEXP_EXTRACT(f.place, r'^(.*):\d+$') AS place_file,
    SAFE_CAST(REGEXP_EXTRACT(f.place, r':(\d+)$') AS INT64) AS place_line
  FROM `{{project}}.{{dataset}}.findings_latest` AS f
  JOIN runs AS r
    ON r.repo = f.repo AND r.pr IS NOT DISTINCT FROM f.pr AND r.head = f.head AND r.reviewer = f.reviewer
    AND COALESCE(f.train_run_at, IF(r.round IS NULL, f.recorded_at, NULL)) IS NOT DISTINCT FROM r.train_run_at
  WHERE f.kind = 'kept' AND f.recorded_at >= r.recorded_at
),
-- Same place, read both ways and from the places themselves: the car report never matches two late reviews.
-- A finding is its id AND its run: two close-out runs of one reviewer can both have a C1. other_run is
-- known only where the row says whose finding it names; else the named finding is the one within 15 lines.
pairs AS (
  SELECT
    a.repo, a.pr, a.head, a.finding_id AS id, a.train_run_at AS id_run,
    other AS other_id, CAST(NULL AS TIMESTAMP) AS other_run, a.train_run_at IS NULL AS other_run_known
  FROM kept AS a, UNNEST(a.overlap_ids) AS other
  UNION DISTINCT
  SELECT b.repo, b.pr, b.head, mine AS id, CAST(NULL AS TIMESTAMP) AS id_run, b.finding_id AS other_id, CAST(NULL AS TIMESTAMP) AS other_run, TRUE AS other_run_known
  FROM kept AS b, UNNEST(b.overlap_ids) AS mine
  WHERE b.train_run_at IS NULL
  UNION DISTINCT
  SELECT a.repo, a.pr, a.head, a.finding_id AS id, a.train_run_at AS id_run, b.finding_id AS other_id, b.train_run_at AS other_run, TRUE AS other_run_known
  FROM kept AS a
  JOIN kept AS b
    ON b.repo = a.repo AND b.pr IS NOT DISTINCT FROM a.pr AND b.head = a.head AND b.reviewer != a.reviewer
    AND b.place_file = a.place_file AND ABS(b.place_line - a.place_line) <= 15
),
shared AS (
  SELECT DISTINCT p.repo, p.pr, p.head, p.id, p.id_run
  FROM pairs AS p
  JOIN kept AS me
    ON me.repo = p.repo AND me.pr IS NOT DISTINCT FROM p.pr AND me.head = p.head AND me.finding_id = p.id AND me.train_run_at IS NOT DISTINCT FROM p.id_run
  JOIN kept AS other
    ON other.repo = p.repo AND other.pr IS NOT DISTINCT FROM p.pr AND other.head = p.head AND other.finding_id = p.other_id
    AND IF(
      p.other_run_known,
      other.train_run_at IS NOT DISTINCT FROM p.other_run,
      me.place_line IS NULL OR other.place_line IS NULL
        OR (other.place_file = me.place_file AND ABS(other.place_line - me.place_line) <= 15)
    )
  WHERE other.reviewer != me.reviewer AND other.verdict != 'false'
),
judged AS (
  SELECT
    k.repo, k.pr, k.head, k.reviewer, k.train_run_at,
    COUNTIF(k.verdict = 'real') AS real_listed,
    COUNTIF(k.verdict = 'real' AND s.id IS NULL) AS unique_real,
    COUNTIF(k.verdict = 'real' AND s.id IS NULL AND k.severity IN ('P0', 'P1', 'P2')) AS unique_real_critical,
    COUNTIF(k.verdict = 'real' AND s.id IS NULL AND k.severity IN ('P0', 'P1')) AS unique_real_p1,
    COUNTIF(k.verdict = 'real' AND s.id IS NULL AND k.severity = 'P2') AS unique_real_p2
  FROM kept AS k
  LEFT JOIN shared AS s ON s.repo = k.repo AND s.pr IS NOT DISTINCT FROM k.pr AND s.head = k.head AND s.id = k.finding_id AND s.id_run IS NOT DISTINCT FROM k.train_run_at
  GROUP BY k.repo, k.pr, k.head, k.reviewer, k.train_run_at
),
dated AS (
  SELECT
    r.* EXCEPT (train_issue),
    COALESCE(r.train_issue, c.train_issue) AS train_issue,
    c.opened_at AS car_opened_at,
    CASE r.scope WHEN 'car' THEN r.reviewer WHEN 'close-out' THEN CONCAT(r.reviewer, ' close-out') ELSE CONCAT(r.reviewer, IF(r.source = 'grill', ' grill', ' ad-hoc')) END AS reviewer_series,
    IF(
      r.model_unrecorded,
      CASE r.reviewer WHEN 'sonnet' THEN 'claude-sonnet-5-5' WHEN 'gemini' THEN 'gemini-3.1-pro-preview' WHEN 'codex' THEN 'gpt-6-sol' END,
      NULLIF(LOWER(TRIM(r.model)), '')
    ) AS model_series,
    CASE
      WHEN r.scope != 'car' THEN r.train_run_at
      WHEN l.landed_at IS NOT NULL THEN l.landed_at
      WHEN s.saved_at IS NOT NULL AND r.source != 'backfill' THEN s.saved_at
      WHEN c.opened_at IS NOT NULL THEN c.opened_at
      ELSE r.recorded_at
    END AS landed_at,
    CASE
      WHEN r.scope != 'car' THEN 'run recorded'
      WHEN l.landed_at IS NOT NULL THEN 'landed'
      WHEN s.saved_at IS NOT NULL AND r.source != 'backfill' THEN 'round saved'
      WHEN c.opened_at IS NOT NULL THEN 'car opened'
      ELSE 'written'
    END AS dated_by,
    IFNULL(n.reviewers, 1) <= 1 AS alone,
    j.real_listed, j.unique_real, j.unique_real_critical, j.unique_real_p1, j.unique_real_p2
  FROM runs AS r
  LEFT JOIN `{{project}}.{{dataset}}.cars_latest` AS c ON c.repo = r.repo AND c.pr = r.pr
  LEFT JOIN landed AS l ON l.repo = r.repo AND l.pr = r.pr AND l.reviewer = r.reviewer AND l.head = r.head
  LEFT JOIN saved AS s ON s.repo = r.repo AND s.pr = r.pr AND s.head = r.head
  LEFT JOIN readers AS n ON n.repo = r.repo AND n.pr IS NOT DISTINCT FROM r.pr AND n.head = r.head AND n.scope = r.scope
  LEFT JOIN judged AS j ON j.repo = r.repo AND j.pr IS NOT DISTINCT FROM r.pr AND j.head = r.head AND j.reviewer = r.reviewer AND j.train_run_at IS NOT DISTINCT FROM r.train_run_at
)
SELECT
  d.pr,
  d.head,
  d.round,
  d.scope,
  d.source,
  d.recorded_at,
  d.train_issue,
  d.train_run_at,
  d.car_opened_at,
  d.reviewer_series AS reviewer,
  d.reviewer AS reviewer_key,
  d.model_series AS model,
  d.model_unrecorded,
  d.effort,
  d.landed_at,
  DATE(d.landed_at, '{{time_zone}}') AS day,
  d.dated_by,
  d.alone,
  d.kept,
  d.verified_real,
  d.verified_false,
  d.design,
  d.pending,
  d.real_critical,
  d.same_place,
  d.dropped,
  d.changed_read,
  d.changed_files,
  d.seconds,
  d.billing,
  d.fallback,
  d.plan_limit_hit,
  d.plan_cost_usd,
  d.late,
  -- The unique counts are known only where the triage's own count is.
  IF(d.verified_real IS NULL, NULL, IFNULL(d.unique_real, 0)) AS unique_real,
  IF(d.verified_real IS NULL, NULL, IFNULL(d.unique_real_critical, 0)) AS unique_real_critical,
  IF(d.verified_real IS NULL, NULL, IFNULL(d.unique_real_p1, 0)) AS unique_real_p1,
  IF(d.verified_real IS NULL, NULL, IFNULL(d.unique_real_p2, 0)) AS unique_real_p2,
  IF(d.verified_real IS NULL, NULL, IF(d.alone, IFNULL(d.unique_real, 0), 0)) AS unique_real_alone,
  IF(d.verified_real IS NULL, NULL, GREATEST(d.verified_real - IFNULL(d.real_listed, 0), 0)) AS unique_unknown,
  d.cost_usd,
  d.cost_usd IS NULL AND IFNULL(d.tokens_input, 0) = 0 AND IFNULL(d.tokens_output, 0) = 0 AND REGEXP_CONTAINS(IFNULL(d.gate, ''), r'^FAIL \(.*empty answer') AND IFNULL(d.kept, 0) = 0 AS failed_no_usage,
  CASE
    WHEN d.gate IS NULL OR STARTS_WITH(d.gate, 'PASS') OR REGEXP_CONTAINS(d.gate, r'critical')
      OR (REGEXP_CONTAINS(d.gate, r'outside the read allowlist') AND (d.changed_read IS NULL OR d.changed_read > 0 OR d.changed_files = 0))
      OR (REGEXP_CONTAINS(d.gate, r'reviewed without reading any file') AND d.changed_files = 0) THEN NULL
    WHEN REGEXP_CONTAINS(d.gate, r'\b(?:API|HTTP) 402\b') THEN 'balance'
    WHEN REGEXP_CONTAINS(d.gate, r'429 on every try') THEN 'quota'
    ELSE 'error'
  END AS failed,
  d.cost_usd * IFNULL(x.factor, 1) AS cost_effective_usd,
  x.name AS discount,
  x.factor AS discount_factor,
  x.valid_until AS discount_until,
  d.repo
FROM dated AS d
LEFT JOIN `{{project}}.{{dataset}}.reviewer_discounts` AS x
  ON x.reviewer = SPLIT(d.reviewer, '_')[OFFSET(0)]
  AND x.model = d.model_series
  AND DATE(d.landed_at, '{{time_zone}}') BETWEEN x.valid_from AND x.valid_until
-- Two discounts on one model on one day: the larger, once; a close-out run's train_run_at keeps two runs apart.
QUALIFY ROW_NUMBER() OVER (PARTITION BY d.repo, d.pr, d.head, d.reviewer, d.recorded_at, d.train_run_at ORDER BY x.factor) = 1
