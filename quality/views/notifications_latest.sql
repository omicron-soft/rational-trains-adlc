-- A notice's rows share its notification_id (#1272): the newest is its state, its push's outcome once it has one.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.notifications_latest` AS
SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo)
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), notification_id ORDER BY recorded_at DESC) AS rn
  FROM `{{project}}.{{dataset}}.notifications`
)
WHERE rn = 1
