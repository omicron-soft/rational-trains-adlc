-- helper of v_train_scorecard
-- bool: eslint_ok, jscpd_ok, knip_ok, depcruise_ok, osv_ok, semgrep_ok, deps_ok, rt_tsc_ok, rt_max_lines_ok, rt_max_lines_applies
-- A rule's count is taken only through its tool's `ok`: no row under a tool that ran is 0, under one that did not, NULL.
CREATE VIEW _scorecard_static AS
SELECT
  tr.repo,
  tr.train_issue,
  countif(s.kind = 'tool') AS tools,
  countif(s.kind = 'tool' AND s.status IN ('did not run', 'unavailable', 'failed')) AS tools_not_run,
  string_agg(if(s.kind = 'tool' AND s.status IN ('did not run', 'unavailable', 'failed'), s.tool, NULL), ', ' ORDER BY s.tool) AS tools_not_run_names,
  -- Every tool the registry ran that has no column below (a product's, #475), with its findings.
  string_agg(if(s.kind = 'tool' AND s.status = 'ok' AND s.tool NOT IN ('eslint', 'jscpd', 'knip', 'depcruise', 'osv', 'semgrep', 'deps', 'rt-tsc', 'rt-max-lines', 'crapper'), s.tool || ' ' || ifnull(s.count, 'ran'), NULL), ', ' ORDER BY s.tool) AS other_tools,
  logical_or(s.kind = 'tool' AND s.tool = 'eslint' AND s.status = 'ok') AS eslint_ok,
  logical_or(s.kind = 'tool' AND s.tool = 'jscpd' AND s.status = 'ok') AS jscpd_ok,
  logical_or(s.kind = 'tool' AND s.tool = 'knip' AND s.status = 'ok') AS knip_ok,
  logical_or(s.kind = 'tool' AND s.tool = 'depcruise' AND s.status = 'ok') AS depcruise_ok,
  logical_or(s.kind = 'tool' AND s.tool = 'osv' AND s.status = 'ok') AS osv_ok,
  logical_or(s.kind = 'tool' AND s.tool = 'semgrep' AND s.status = 'ok') AS semgrep_ok,
  logical_or(s.kind = 'tool' AND s.tool = 'deps' AND s.status = 'ok') AS deps_ok,
  logical_or(s.kind = 'tool' AND s.tool = 'rt-tsc' AND s.status = 'ok') AS rt_tsc_ok,
  logical_or(s.kind = 'tool' AND s.tool = 'rt-max-lines' AND s.status = 'ok') AS rt_max_lines_ok,
  logical_or(s.kind = 'tool' AND s.tool = 'rt-max-lines' AND s.status != 'not applicable') AS rt_max_lines_applies,
  -- tsconfig.strict.json's codes are strict/TSnnnn (#307), every other rule tsconfig.json's.
  SUM(if(s.kind = 'rule' AND s.tool = 'rt-tsc' AND NOT starts_with(s.rule, 'strict/'), s.count, NULL)) AS tsc_errors,
  SUM(if(s.kind = 'rule' AND s.tool = 'rt-tsc' AND starts_with(s.rule, 'strict/'), s.count, NULL)) AS tsc_strict_errors,
  -- ESLint's figure is the rules the ratchet holds; a `reportOnly` rule is counted beside it, never in it.
  SUM(if(s.kind = 'rule' AND s.tool = 'eslint' AND s.held AND NOT ends_with(s.rule, ':excess'), s.count, NULL)) AS eslint_findings,
  SUM(if(s.kind = 'rule' AND s.tool = 'eslint' AND NOT s.held AND NOT ends_with(s.rule, ':excess'), s.count, NULL)) AS eslint_reported,
  countif(s.kind = 'rule' AND s.tool = 'eslint' AND s.held AND NOT ends_with(s.rule, ':excess')) AS eslint_rules_held,
  SUM(if(s.kind = 'rule' AND s.tool = 'eslint' AND s.held AND starts_with(s.rule, 'sonarjs/') AND NOT ends_with(s.rule, ':excess'), s.count, NULL)) AS sonarjs_findings,
  -- The factory's long files are rt-max-lines' (#975), a product's ESLint's.
  SUM(if(s.kind = 'rule' AND s.tool IN ('eslint', 'rt-max-lines') AND s.rule = 'max-lines', s.count, NULL)) AS files_over_800_lines,
  -- No row when the second pass ran out of time: NULL, though ESLint ran.
  MAX(if(s.kind = 'metric' AND s.tool = 'eslint' AND s.rule = 'complexity-max', s.value, NULL)) AS complexity_max,
  MAX(if(s.kind = 'metric' AND s.tool = 'eslint' AND s.rule = 'cognitive-max', s.value, NULL)) AS cognitive_max,
  MAX(if(s.kind = 'metric' AND s.tool = 'eslint' AND s.rule = 'cognitive-p90', s.value, NULL)) AS cognitive_p90,
  SUM(if(s.kind = 'rule' AND s.tool = 'jscpd' AND s.rule = 'duplicated-lines', s.count, NULL)) AS duplicated_lines,
  MAX(if(s.kind = 'metric' AND s.tool = 'jscpd' AND s.rule = 'percentage', s.value, NULL)) AS duplication_pct,
  SUM(if(s.kind = 'rule' AND s.tool = 'knip' AND s.rule = 'unused-exports', s.count, NULL)) AS unused_exports,
  -- import-cycle counts imports that are part of a cycle, not cycles.
  SUM(if(s.kind = 'rule' AND s.tool = 'depcruise' AND s.rule = 'import-cycle', s.count, NULL)) AS cycle_imports,
  SUM(if(s.kind = 'rule' AND s.tool = 'osv' AND s.rule = 'critical', s.count, NULL)) AS osv_critical,
  SUM(if(s.kind = 'rule' AND s.tool = 'osv' AND s.rule = 'high', s.count, NULL)) AS osv_high,
  MAX(if(s.kind = 'tool' AND s.tool = 'semgrep', s.count, NULL)) AS semgrep_findings,
  SUM(if(s.kind = 'rule' AND s.tool = 'semgrep' AND LOWER(IFNULL(s.severity, '')) = 'error', s.count, NULL)) AS semgrep_error,
  SUM(if(s.kind = 'rule' AND s.tool = 'semgrep' AND LOWER(IFNULL(s.severity, '')) = 'warning', s.count, NULL)) AS semgrep_warning,
  SUM(if(s.kind = 'rule' AND s.tool = 'semgrep' AND LOWER(IFNULL(s.severity, '')) = 'info', s.count, NULL)) AS semgrep_info,
  -- A deps half that was not counted writes no rule row: NULL, though the tool ran.
  SUM(if(s.kind = 'rule' AND s.tool = 'deps' AND starts_with(s.rule, 'dependabot-'), s.count, NULL)) AS dependabot_open,
  SUM(if(s.kind = 'rule' AND s.tool = 'deps' AND s.rule = 'outdated-major', s.count, NULL)) AS outdated_major
FROM _scorecard_train_run AS tr
JOIN static_findings_latest AS s ON s.repo = tr.repo AND s.run_id = tr.run_id
GROUP BY tr.repo, tr.train_issue
