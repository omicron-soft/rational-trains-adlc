-- event_id is made from what the moment is (journal.mjs trainEventRow), never when, so a retried write collapses here.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.train_events_latest` AS
SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo)
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), event_id ORDER BY recorded_at DESC) AS rn
  FROM `{{project}}.{{dataset}}.train_events`
)
WHERE rn = 1
