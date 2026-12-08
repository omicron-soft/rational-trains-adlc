-- twin of quality/views/v_coverage_trend.sql a6407f3f6c8b
CREATE VIEW v_coverage_trend AS
SELECT
  r.started_at,
  date_tz(r.started_at, '{{time_zone}}') AS day,
  r.run_id,
  r.branch,
  r.label,
  '(all)' AS dir,
  CAST(NULL AS INTEGER) AS files,
  r.coverage_lines_pct AS lines_pct,
  r.coverage_statements_pct AS statements_pct,
  r.coverage_branches_pct AS branches_pct,
  r.coverage_functions_pct AS functions_pct,
  r.repo
FROM test_runs_latest AS r
WHERE r.coverage_lines_pct IS NOT NULL AND IFNULL(r.scope, 'full') = 'full'
UNION ALL
SELECT
  d.started_at,
  date_tz(d.started_at, '{{time_zone}}'),
  d.run_id,
  r.branch,
  r.label,
  d.dir,
  d.files,
  d.lines_pct,
  d.statements_pct,
  d.branches_pct,
  d.functions_pct,
  d.repo
FROM coverage_dirs_latest AS d
LEFT JOIN test_runs_latest AS r USING (repo, run_id)
WHERE IFNULL(r.scope, 'full') = 'full'
