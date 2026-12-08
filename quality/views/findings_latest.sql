-- train_run_at is in the key: two runs of a train-level review on one merge commit keep their findings apart.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.findings_latest` AS
SELECT l.* REPLACE (COALESCE(l.car_issue, i.car_issue) AS car_issue, COALESCE(l.train_issue, i.train_issue) AS train_issue)
FROM (
  SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo)
  FROM (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), pr, head, finding_id, train_run_at ORDER BY recorded_at DESC) AS rn
    FROM `{{project}}.{{dataset}}.findings`
  )
  WHERE rn = 1
) AS l
LEFT JOIN `{{project}}.{{dataset}}.car_identity` AS i ON i.repo = l.repo AND i.pr = l.pr
