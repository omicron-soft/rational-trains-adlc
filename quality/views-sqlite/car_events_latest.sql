-- twin of quality/views/car_events_latest.sql c28cee38cd72
CREATE VIEW car_events_latest AS
WITH events AS (
  SELECT {{columns:car_events -repo -rt_version -plugin_version -node_version -settings_digest}}, repo_key AS repo, first_rt_version AS rt_version,
    first_plugin_version AS plugin_version, first_node_version AS node_version, first_settings_digest AS settings_digest
  FROM (
    SELECT
      *,
      COALESCE(repo, '{{repo}}') AS repo_key,
      ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), event_id ORDER BY recorded_at DESC) AS rn,
      FIRST_VALUE(rt_version) OVER first_row AS first_rt_version,
      FIRST_VALUE(plugin_version) OVER first_row AS first_plugin_version,
      FIRST_VALUE(node_version) OVER first_row AS first_node_version,
      FIRST_VALUE(settings_digest) OVER first_row AS first_settings_digest
    FROM car_events
    WINDOW first_row AS (PARTITION BY COALESCE(repo, '{{repo}}'), event_id ORDER BY recorded_at)
  )
  WHERE rn = 1
),
branches AS (
  SELECT repo, branch, newest(pr, opened_at) AS pr
  FROM cars_latest
  WHERE branch IS NOT NULL
  GROUP BY repo, branch
)
SELECT {{columns:car_events -pr -repo -rt_version -plugin_version -node_version -settings_digest -car_issue @e}}, e.repo, e.rt_version, e.plugin_version, e.node_version,
  e.settings_digest, COALESCE(e.pr, b.pr) AS pr, COALESCE(e.car_issue, i.car_issue) AS car_issue, i.train_issue
FROM events AS e
LEFT JOIN branches AS b ON e.pr IS NULL AND b.repo = e.repo AND b.branch = e.branch
LEFT JOIN car_identity AS i ON i.repo = e.repo AND i.pr = COALESCE(e.pr, b.pr)
