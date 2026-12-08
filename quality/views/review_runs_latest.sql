-- A train-level review (no round) keys on its run: train_run_at, else recorded_at (older rows). A re-run is
-- a new paid review, never an update of the first.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.review_runs_latest` AS
SELECT l.* REPLACE (COALESCE(l.car_issue, i.car_issue) AS car_issue, COALESCE(l.train_issue, i.train_issue) AS train_issue)
FROM (
  SELECT * EXCEPT (rn, train_run_at) REPLACE (COALESCE(repo, '{{repo}}') AS repo), IF(round IS NULL, COALESCE(train_run_at, recorded_at), NULL) AS train_run_at
  FROM (
    SELECT *, ROW_NUMBER() OVER (
      PARTITION BY COALESCE(repo, '{{repo}}'), pr, head, reviewer, IF(round IS NULL, COALESCE(train_run_at, recorded_at), NULL)
      ORDER BY recorded_at DESC
    ) AS rn
    FROM `{{project}}.{{dataset}}.review_runs`
  )
  WHERE rn = 1
) AS l
LEFT JOIN `{{project}}.{{dataset}}.car_identity` AS i ON i.repo = l.repo AND i.pr = l.pr
