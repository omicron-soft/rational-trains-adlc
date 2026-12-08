-- A run before its PR existed takes its branch's newest PR. rt_version and the provenance are the FIRST row's: sync.mjs
-- rewrites events stamped with the syncing checkout's version and provenance, not the ride's (#1013 L4).
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.car_events_latest` AS
WITH events AS (
  SELECT * EXCEPT (rn, first_rt_version, first_plugin_version, first_node_version, first_settings_digest)
    REPLACE (COALESCE(repo, '{{repo}}') AS repo, first_rt_version AS rt_version, first_plugin_version AS plugin_version,
      first_node_version AS node_version, first_settings_digest AS settings_digest)
  FROM (
    SELECT
      *,
      ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), event_id ORDER BY recorded_at DESC) AS rn,
      FIRST_VALUE(rt_version) OVER first_row AS first_rt_version,
      FIRST_VALUE(plugin_version) OVER first_row AS first_plugin_version,
      FIRST_VALUE(node_version) OVER first_row AS first_node_version,
      FIRST_VALUE(settings_digest) OVER first_row AS first_settings_digest
    FROM `{{project}}.{{dataset}}.car_events`
    WINDOW first_row AS (PARTITION BY COALESCE(repo, '{{repo}}'), event_id ORDER BY recorded_at)
  )
  WHERE rn = 1
),
branches AS (
  SELECT repo, branch, ARRAY_AGG(pr ORDER BY opened_at DESC LIMIT 1)[OFFSET(0)] AS pr
  FROM `{{project}}.{{dataset}}.cars_latest`
  WHERE branch IS NOT NULL
  GROUP BY repo, branch
)
SELECT e.* EXCEPT (pr, car_issue), COALESCE(e.pr, b.pr) AS pr, COALESCE(e.car_issue, i.car_issue) AS car_issue, i.train_issue
FROM events e
LEFT JOIN branches b ON e.pr IS NULL AND b.repo = e.repo AND b.branch = e.branch
LEFT JOIN `{{project}}.{{dataset}}.car_identity` AS i ON i.repo = e.repo AND i.pr = COALESCE(e.pr, b.pr)
