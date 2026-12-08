-- twin of quality/views/review_runs_facts.sql f0a232c347fe
-- bool: model_unrecorded, alone, failed_no_usage, fallback, plan_limit_hit
CREATE VIEW review_runs_facts AS
WITH runs AS (
  SELECT
    r.*,
    CASE WHEN r.source IN ('grill', 'review') THEN 'planning' WHEN r.round IS NULL THEN 'close-out' ELSE 'car' END AS scope,
    r.model IS NULL AND r.source = 'backfill' AND r.reviewer IN ('sonnet', 'gemini', 'codex') AS model_unrecorded
  FROM review_runs_latest AS r
),
landed AS (
  SELECT repo, pr, reviewer, head, MAX(ts) AS landed_at
  FROM car_events_latest
  WHERE stage = 'review_landed' AND reviewer IS NOT NULL AND head IS NOT NULL
  GROUP BY repo, pr, reviewer, head
),
saved AS (
  SELECT repo, pr, head, MAX(ts) AS saved_at
  FROM car_events_latest
  WHERE stage = 'round_recorded' AND head IS NOT NULL
  GROUP BY repo, pr, head
),
readers AS (
  SELECT repo, pr, head, scope, COUNT(DISTINCT reviewer) AS reviewers
  FROM runs
  GROUP BY repo, pr, head, scope
),
kept AS (
  SELECT
    f.repo, f.pr, f.head, f.reviewer, r.train_run_at, f.finding_id, f.severity, IFNULL(f.verdict, 'pending') AS verdict, f.overlap_ids,
    regexp_extract(f.place, '^(.*):\d+$') AS place_file,
    safe_int(regexp_extract(f.place, ':(\d+)$')) AS place_line
  FROM findings_latest AS f
  JOIN runs AS r
    ON r.repo = f.repo AND r.pr IS NOT DISTINCT FROM f.pr AND r.head = f.head AND r.reviewer = f.reviewer
    AND COALESCE(f.train_run_at, if(r.round IS NULL, f.recorded_at, NULL)) IS NOT DISTINCT FROM r.train_run_at
  WHERE f.kind = 'kept' AND f.recorded_at >= r.recorded_at
),
pairs AS (
  SELECT a.repo, a.pr, a.head, a.finding_id AS id, a.train_run_at AS id_run, other.value AS other_id, NULL AS other_run, a.train_run_at IS NULL AS other_run_known
  FROM kept AS a, json_each(a.overlap_ids) AS other
  UNION
  SELECT b.repo, b.pr, b.head, mine.value AS id, NULL AS id_run, b.finding_id AS other_id, NULL AS other_run, TRUE AS other_run_known
  FROM kept AS b, json_each(b.overlap_ids) AS mine
  WHERE b.train_run_at IS NULL
  UNION
  SELECT a.repo, a.pr, a.head, a.finding_id AS id, a.train_run_at AS id_run, b.finding_id AS other_id, b.train_run_at AS other_run, TRUE AS other_run_known
  FROM kept AS a
  JOIN kept AS b
    ON b.repo = a.repo AND b.pr IS NOT DISTINCT FROM a.pr AND b.head = a.head AND b.reviewer != a.reviewer
    AND b.place_file = a.place_file AND abs(b.place_line - a.place_line) <= 15
),
shared AS (
  SELECT DISTINCT p.repo, p.pr, p.head, p.id, p.id_run
  FROM pairs AS p
  JOIN kept AS me
    ON me.repo = p.repo AND me.pr IS NOT DISTINCT FROM p.pr AND me.head = p.head AND me.finding_id = p.id AND me.train_run_at IS NOT DISTINCT FROM p.id_run
  JOIN kept AS other
    ON other.repo = p.repo AND other.pr IS NOT DISTINCT FROM p.pr AND other.head = p.head AND other.finding_id = p.other_id
    AND if(
      p.other_run_known,
      other.train_run_at IS NOT DISTINCT FROM p.other_run,
      me.place_line IS NULL OR other.place_line IS NULL
        OR (other.place_file = me.place_file AND abs(other.place_line - me.place_line) <= 15)
    )
  WHERE other.reviewer != me.reviewer AND other.verdict != 'false'
),
judged AS (
  SELECT
    k.repo, k.pr, k.head, k.reviewer, k.train_run_at,
    countif(k.verdict = 'real') AS real_listed,
    countif(k.verdict = 'real' AND s.id IS NULL) AS unique_real,
    countif(k.verdict = 'real' AND s.id IS NULL AND k.severity IN ('P0', 'P1', 'P2')) AS unique_real_critical,
    countif(k.verdict = 'real' AND s.id IS NULL AND k.severity IN ('P0', 'P1')) AS unique_real_p1,
    countif(k.verdict = 'real' AND s.id IS NULL AND k.severity = 'P2') AS unique_real_p2
  FROM kept AS k
  LEFT JOIN shared AS s ON s.repo = k.repo AND s.pr IS NOT DISTINCT FROM k.pr AND s.head = k.head AND s.id = k.finding_id AND s.id_run IS NOT DISTINCT FROM k.train_run_at
  GROUP BY k.repo, k.pr, k.head, k.reviewer, k.train_run_at
),
dated AS (
  SELECT
    {{columns:review_runs -train_issue @r}},
    r.scope,
    r.model_unrecorded,
    COALESCE(r.train_issue, c.train_issue) AS train_issue,
    c.opened_at AS car_opened_at,
    CASE r.scope WHEN 'car' THEN r.reviewer WHEN 'close-out' THEN r.reviewer || ' close-out' ELSE r.reviewer || if(r.source = 'grill', ' grill', ' ad-hoc') END AS reviewer_series,
    if(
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
  LEFT JOIN cars_latest AS c ON c.repo = r.repo AND c.pr = r.pr
  LEFT JOIN landed AS l ON l.repo = r.repo AND l.pr = r.pr AND l.reviewer = r.reviewer AND l.head = r.head
  LEFT JOIN saved AS s ON s.repo = r.repo AND s.pr = r.pr AND s.head = r.head
  LEFT JOIN readers AS n ON n.repo = r.repo AND n.pr IS NOT DISTINCT FROM r.pr AND n.head = r.head AND n.scope = r.scope
  LEFT JOIN judged AS j ON j.repo = r.repo AND j.pr IS NOT DISTINCT FROM r.pr AND j.head = r.head AND j.reviewer = r.reviewer AND j.train_run_at IS NOT DISTINCT FROM r.train_run_at
),
priced AS (
  SELECT
    d.*,
    x.name AS discount,
    x.factor AS discount_factor,
    x.valid_until AS discount_until,
    ROW_NUMBER() OVER (PARTITION BY d.repo, d.pr, d.head, d.reviewer, d.recorded_at, d.train_run_at ORDER BY x.factor) AS rn
  FROM dated AS d
  LEFT JOIN reviewer_discounts AS x
    ON x.reviewer = split_part(d.reviewer, '_', 0)
    AND x.model = d.model_series
    AND date_tz(d.landed_at, '{{time_zone}}') BETWEEN x.valid_from AND x.valid_until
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
  date_tz(d.landed_at, '{{time_zone}}') AS day,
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
  if(d.verified_real IS NULL, NULL, IFNULL(d.unique_real, 0)) AS unique_real,
  if(d.verified_real IS NULL, NULL, IFNULL(d.unique_real_critical, 0)) AS unique_real_critical,
  if(d.verified_real IS NULL, NULL, IFNULL(d.unique_real_p1, 0)) AS unique_real_p1,
  if(d.verified_real IS NULL, NULL, IFNULL(d.unique_real_p2, 0)) AS unique_real_p2,
  if(d.verified_real IS NULL, NULL, if(d.alone, IFNULL(d.unique_real, 0), 0)) AS unique_real_alone,
  if(d.verified_real IS NULL, NULL, max(d.verified_real - IFNULL(d.real_listed, 0), 0)) AS unique_unknown,
  d.cost_usd,
  d.cost_usd IS NULL AND IFNULL(d.tokens_input, 0) = 0 AND IFNULL(d.tokens_output, 0) = 0 AND regexp_contains(IFNULL(d.gate, ''), '^FAIL \(.*empty answer') AND IFNULL(d.kept, 0) = 0 AS failed_no_usage,
  CASE
    WHEN d.gate IS NULL OR starts_with(d.gate, 'PASS') OR regexp_contains(d.gate, 'critical')
      OR (regexp_contains(d.gate, 'outside the read allowlist') AND (d.changed_read IS NULL OR d.changed_read > 0 OR d.changed_files = 0))
      OR (regexp_contains(d.gate, 'reviewed without reading any file') AND d.changed_files = 0) THEN NULL
    WHEN regexp_contains(d.gate, '\b(?:API|HTTP) 402\b') THEN 'balance'
    WHEN regexp_contains(d.gate, '429 on every try') THEN 'quota'
    ELSE 'error'
  END AS failed,
  d.cost_usd * IFNULL(d.discount_factor, 1) AS cost_effective_usd,
  d.discount,
  d.discount_factor,
  d.discount_until,
  d.repo
FROM priced AS d
WHERE d.rn = 1
