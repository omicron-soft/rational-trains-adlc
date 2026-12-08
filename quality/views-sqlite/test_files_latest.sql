-- twin of quality/views/test_files_latest.sql 2581d06d4ebe
CREATE VIEW test_files_latest AS
SELECT {{columns:test_files -repo -suite -component -target}}, IFNULL(suite, '') AS suite, IFNULL(component, '') AS component, IFNULL(target, '') AS target, COALESCE(repo, '{{repo}}') AS repo
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), run_id, path, IFNULL(suite, ''), IFNULL(component, ''), IFNULL(target, '') ORDER BY recorded_at DESC) AS rn
  FROM test_files
)
WHERE rn = 1
