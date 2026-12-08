-- The same step marked the same way twice is one event_id, so a retried write changes nothing.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.manual_steps_latest` AS
SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo)
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), step_id ORDER BY recorded_at DESC, event_id) AS rn
  FROM `{{project}}.{{dataset}}.manual_steps`
)
WHERE rn = 1
