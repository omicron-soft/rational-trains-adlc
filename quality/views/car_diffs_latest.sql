-- RAW: no class is stored; railgun_lines classifies, so a classifier change recomputes history and nothing is backfilled.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.car_diffs_latest` AS
WITH diffs AS (
  SELECT * REPLACE (COALESCE(repo, '{{repo}}') AS repo)
  FROM `{{project}}.{{dataset}}.car_diffs`
),
heads AS (
  SELECT repo, pr, ARRAY_AGG(head ORDER BY recorded_at DESC LIMIT 1)[OFFSET(0)] AS head
  FROM diffs
  GROUP BY repo, pr
)
SELECT * EXCEPT (rn)
FROM (
  SELECT d.*, ROW_NUMBER() OVER (PARTITION BY d.repo, d.pr, d.path ORDER BY d.recorded_at DESC) AS rn
  FROM diffs AS d
  JOIN heads AS h ON h.repo = d.repo AND h.pr = d.pr AND h.head = d.head
)
WHERE rn = 1
