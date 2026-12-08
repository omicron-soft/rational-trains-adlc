-- twin of quality/views/car_diffs_latest.sql 794af05a657c
CREATE VIEW car_diffs_latest AS
WITH diffs AS (
  SELECT {{columns:car_diffs -repo}}, COALESCE(repo, '{{repo}}') AS repo
  FROM car_diffs
),
heads AS (
  SELECT repo, pr, newest(head, recorded_at) AS head
  FROM diffs
  GROUP BY repo, pr
)
SELECT {{columns:car_diffs}}
FROM (
  SELECT d.*, ROW_NUMBER() OVER (PARTITION BY d.repo, d.pr, d.path ORDER BY d.recorded_at DESC) AS rn
  FROM diffs AS d
  JOIN heads AS h ON h.repo = d.repo AND h.pr = d.pr AND h.head = d.head
)
WHERE rn = 1
