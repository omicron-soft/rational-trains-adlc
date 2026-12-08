-- kind: tool (the tool's own row, whatever its status), rule (a count against its baseline) or metric (not a count).
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.static_findings_latest` AS
SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo)
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), run_id, tool, kind, rule ORDER BY recorded_at DESC) AS rn
  FROM `{{project}}.{{dataset}}.static_findings`
)
WHERE rn = 1
