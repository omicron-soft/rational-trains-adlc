-- Each write carries every round of its PR: a reader bounds these by the newest row's `rounds` (#1593).
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.review_rounds_latest` AS
SELECT l.* REPLACE (COALESCE(l.car_issue, i.car_issue) AS car_issue), i.train_issue
FROM (
  SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo)
  FROM (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), pr, round ORDER BY recorded_at DESC) AS rn
    FROM `{{project}}.{{dataset}}.review_rounds`
  )
  WHERE rn = 1
) AS l
LEFT JOIN `{{project}}.{{dataset}}.car_identity` AS i ON i.repo = l.repo AND i.pr = l.pr
