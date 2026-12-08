-- A RAW record: nothing reads this view to decide anything.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.usage_reads_latest` AS
SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo)
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), read_id ORDER BY recorded_at DESC) AS rn
  FROM `{{project}}.{{dataset}}.usage_reads`
)
WHERE rn = 1
