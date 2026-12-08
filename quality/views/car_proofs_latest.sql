CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.car_proofs_latest` AS
SELECT l.* REPLACE (COALESCE(l.car_issue, i.car_issue) AS car_issue), i.train_issue
FROM (
  SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo)
  FROM (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), pr, head, sha256 ORDER BY recorded_at DESC) AS rn
    FROM `{{project}}.{{dataset}}.car_proofs`
  )
  WHERE rn = 1
) AS l
LEFT JOIN `{{project}}.{{dataset}}.car_identity` AS i ON i.repo = l.repo AND i.pr = l.pr
