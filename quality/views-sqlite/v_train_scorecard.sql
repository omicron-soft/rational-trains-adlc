-- twin of quality/views/v_train_scorecard.sql 86e246e0a74c
-- bool: released_once, released, manual_releases_after_worse, coverage_lines_pct_worse, coverage_branches_pct_worse, type_checked_pct_worse
-- bool: tsc_errors_worse, tsc_strict_errors_worse, crap_over_30_worse
-- bool: eslint_findings_worse, sonarjs_findings_worse, duplicated_lines_worse, duplication_pct_worse, files_over_800_lines_worse
-- bool: complexity_max_worse, cognitive_max_worse, cognitive_p90_worse, unused_exports_worse, cycle_imports_worse, osv_critical_worse
-- bool: osv_high_worse, semgrep_findings_worse, semgrep_error_worse, semgrep_warning_worse, semgrep_info_worse, static_tools_not_run_worse
-- bool: dev_time_per_car_min_worse, median_release_time_min_worse, rounds_per_car_worse, median_bare_code_lines_per_car_worse
-- bool: large_cars_pct_worse, sonnet_precision_worse, gemini_precision_worse, gemini_toolless_precision_worse, codex_precision_worse
-- bool: deepseek_precision_worse, codex_closeout_precision_worse, deepseek_closeout_precision_worse
-- bool: prod_exception_session_pct_worse, prod_new_error_types_worse
-- NULL IS "NOT MEASURED", NEVER 0: a tool that ran and found nothing is 0.
-- WORSE: `<figure>_worse` compares with the LAST TRAIN BEFORE IT THAT HAS ONE, by its first PR's day; NULL: nothing
-- to compare. Lower is worse for coverage and precision, higher for everything else.
CREATE VIEW v_train_scorecard AS
WITH figures AS MATERIALIZED (
  SELECT
    t.repo,
    t.train_issue,
    t.train_url,
    t.started_at,
    t.cars,
    t.merged,
    t.released_once,
    t.release_version,
    t.first_version,
    t.last_version,
    t.released_at IS NOT NULL AS released,
    t.released_at,
    if(t.version IS NULL OR t.released_at IS NULL, NULL, IFNULL(m.releases, 0)) AS manual_releases_after,
    COALESCE(c.lines_pct, n.lines_pct) AS coverage_lines_pct,
    COALESCE(c.branches_pct, n.branches_pct) AS coverage_branches_pct,
    COALESCE(c.run_id, n.run_id) AS coverage_run_id,
    COALESCE(c.started_at, n.started_at) AS coverage_at,
    CASE WHEN c.run_id IS NOT NULL THEN 'own build' WHEN n.run_id IS NOT NULL THEN 'nightly on main' END AS coverage_source,
    if(c.run_id IS NOT NULL OR n.run_id IS NOT NULL, 'measured', 'not run') AS coverage_state,
    CASE
      WHEN c.run_id IS NOT NULL THEN NULL
      WHEN n.run_id IS NOT NULL THEN format('nightly on main, %d h after the release', CAST(n.started_at - t.released_at AS INTEGER) / 3600)
      WHEN t.released_at IS NULL THEN 'no build of its own yet: the close-out takes one'
      ELSE 'no build of its own, and no nightly on main since its release'
    END AS coverage_note,
    if(t.released_once, c.changed_lines_pct, NULL) AS coverage_changed_lines_pct,
    if(t.released_once, c.changed_branches_pct, NULL) AS coverage_changed_branches_pct,
    tr.type_checked_pct AS type_checked_pct,
    if(s.rt_tsc_ok, IFNULL(s.tsc_errors, 0), NULL) AS tsc_errors,
    if(s.rt_tsc_ok, IFNULL(s.tsc_strict_errors, 0), NULL) AS tsc_strict_errors,
    if(cr.ok, IFNULL(cr.over_30, 0), NULL) AS crap_over_30,
    cr.run_id AS crap_run_id,
    cr.started_at AS crap_run_at,
    cr.source AS crap_source,
    if(s.eslint_ok, IFNULL(s.eslint_findings, 0), NULL) AS eslint_findings,
    if(s.eslint_ok, IFNULL(s.eslint_reported, 0), NULL) AS eslint_reported,
    if(s.eslint_ok, s.eslint_rules_held, NULL) AS eslint_rules_held,
    if(s.eslint_ok, IFNULL(s.sonarjs_findings, 0), NULL) AS sonarjs_findings,
    if(s.jscpd_ok, IFNULL(s.duplicated_lines, 0), NULL) AS duplicated_lines,
    if(s.jscpd_ok, s.duplication_pct, NULL) AS duplication_pct,
    if(if(s.rt_max_lines_applies, s.rt_max_lines_ok, s.eslint_ok), IFNULL(s.files_over_800_lines, 0), NULL) AS files_over_800_lines,
    if(s.eslint_ok, s.complexity_max, NULL) AS complexity_max,
    if(s.eslint_ok, s.cognitive_max, NULL) AS cognitive_max,
    if(s.eslint_ok, s.cognitive_p90, NULL) AS cognitive_p90,
    if(s.knip_ok, IFNULL(s.unused_exports, 0), NULL) AS unused_exports,
    if(s.depcruise_ok, IFNULL(s.cycle_imports, 0), NULL) AS cycle_imports,
    if(s.osv_ok, IFNULL(s.osv_critical, 0), NULL) AS osv_critical,
    if(s.osv_ok, IFNULL(s.osv_high, 0), NULL) AS osv_high,
    if(s.semgrep_ok, s.semgrep_findings, NULL) AS semgrep_findings,
    if(s.semgrep_ok, IFNULL(s.semgrep_error, 0), NULL) AS semgrep_error,
    if(s.semgrep_ok, IFNULL(s.semgrep_warning, 0), NULL) AS semgrep_warning,
    if(s.semgrep_ok, IFNULL(s.semgrep_info, 0), NULL) AS semgrep_info,
    if(s.deps_ok, s.dependabot_open, NULL) AS dependabot_open,
    if(s.deps_ok, s.outdated_major, NULL) AS outdated_major,
    if(s.tools > 0, s.tools, NULL) AS static_tools,
    if(s.tools > 0, s.tools_not_run, NULL) AS static_tools_not_run,
    s.tools_not_run_names AS static_tools_not_run_names,
    s.other_tools AS static_other_tools,
    if(s.tools > 0, tr.run_id, NULL) AS static_run_id,
    if(s.tools > 0, tr.started_at, NULL) AS static_run_at,
    if(s.tools > 0, tr.run_of, NULL) AS static_run_of,
    ROUND(safe_divide(t.dev_time_min, t.dev_time_cars), 1) AS dev_time_per_car_min,
    t.dev_time_min,
    t.dev_time_cars,
    t.median_release_time_min,
    ROUND(r.rounds_per_car, 2) AS rounds_per_car,
    cm.runs AS compute_runs,
    -- NUMERIC's ROUND, half away from zero on its nine decimals: ROUND(2.405, 2) of the REAL is 2.4, BigQuery's 2.41.
    ROUND(ROUND(cm.cost_usd * 1e9) / 1e7) / 100.0 AS compute_cost_usd,
    cm.unpriced_runs AS compute_unpriced_runs,
    if(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs, sz.sized_prs, NULL) AS sized_cars,
    if(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs AND sz.partial_prs = 0, ROUND(sz.median_bare, 1), NULL) AS median_bare_code_lines_per_car,
    if(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs, ROUND(sz.median_code, 1), NULL) AS median_code_lines_per_car,
    if(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs, ROUND(sz.median_total, 1), NULL) AS median_total_lines_per_car,
    if(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs AND sz.partial_prs = 0 AND sz.uncapped_prs = 0, ROUND(100.0 * sz.large_prs / sz.sized_prs, 1), NULL) AS large_cars_pct,
    if(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs AND sz.partial_prs = 0 AND sz.uncapped_prs = 0, sz.cap_min, NULL) AS large_cap_min,
    if(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs AND sz.partial_prs = 0 AND sz.uncapped_prs = 0, sz.cap_max, NULL) AS large_cap_max,
    v.sonnet_real,
    v.sonnet_false,
    safe_divide(v.sonnet_real, v.sonnet_real + v.sonnet_false) AS sonnet_precision,
    v.gemini_real,
    v.gemini_false,
    safe_divide(v.gemini_real, v.gemini_real + v.gemini_false) AS gemini_precision,
    v.gemini_toolless_real,
    v.gemini_toolless_false,
    safe_divide(v.gemini_toolless_real, v.gemini_toolless_real + v.gemini_toolless_false) AS gemini_toolless_precision,
    if(v.codex_failure IS NULL, v.codex_real, NULL) AS codex_real,
    if(v.codex_failure IS NULL, v.codex_false, NULL) AS codex_false,
    if(v.codex_failure IS NULL, safe_divide(v.codex_real, v.codex_real + v.codex_false), NULL) AS codex_precision,
    v.deepseek_real,
    v.deepseek_false,
    safe_divide(v.deepseek_real, v.deepseek_real + v.deepseek_false) AS deepseek_precision,
    v.codex_closeout_real,
    v.codex_closeout_false,
    safe_divide(v.codex_closeout_real, v.codex_closeout_real + v.codex_closeout_false) AS codex_closeout_precision,
    v.deepseek_closeout_real,
    v.deepseek_closeout_false,
    safe_divide(v.deepseek_closeout_real, v.deepseek_closeout_real + v.deepseek_closeout_false) AS deepseek_closeout_precision,
    if(v.sonnet_real IS NOT NULL, 'measured', 'not run') AS sonnet_state,
    if(v.sonnet_real IS NOT NULL, NULL, 'no review of its cars recorded') AS sonnet_note,
    if(v.gemini_real IS NOT NULL, 'measured', 'not run') AS gemini_state,
    if(v.gemini_real IS NOT NULL, NULL, 'no review of its cars recorded') AS gemini_note,
    if(v.gemini_toolless_real IS NOT NULL, 'measured', 'not run') AS gemini_toolless_state,
    if(v.gemini_toolless_real IS NOT NULL, NULL, '#1023: a shadow trial, on no car of this train') AS gemini_toolless_note,
    CASE
      WHEN v.codex_failure IS NOT NULL THEN 'failing'
      WHEN v.codex_real IS NOT NULL THEN 'measured'
      WHEN r.codex_configured THEN 'not run'
      WHEN t.started_at >= p.no_per_car_codex_from THEN 'off by policy'
      ELSE 'not run'
    END AS codex_state,
    CASE
      WHEN v.codex_failure IS NOT NULL THEN v.codex_failure
      WHEN v.codex_real IS NOT NULL THEN NULL
      WHEN r.codex_configured THEN 'configured, no review of its cars recorded'
      WHEN t.started_at >= p.no_per_car_codex_from THEN '#479: no per-car Codex'
      ELSE 'no review of its cars recorded'
    END AS codex_note,
    if(v.deepseek_real IS NOT NULL, 'measured', 'not run') AS deepseek_state,
    CASE WHEN v.deepseek_real IS NOT NULL THEN NULL WHEN COALESCE(t.released_at, unixepoch('now', 'subsec')) < p.deepseek_from THEN 'did not exist before 0.5.13 (#848)' ELSE 'no review of its cars recorded' END AS deepseek_note,
    CASE WHEN v.codex_closeout_real IS NOT NULL THEN 'measured' WHEN bc.unread > 0 THEN 'incomplete' ELSE 'not run' END AS codex_closeout_state,
    CASE
      WHEN v.codex_closeout_real IS NOT NULL THEN NULL
      WHEN bc.unread > 0 THEN format('%d of %d briefs read; unread: %s', bc.briefs - bc.unread, bc.briefs, IFNULL(bc.unread_prs, 'a review of the whole train'))
      WHEN t.released_at IS NULL THEN 'the close-out has not run yet'
      ELSE 'no close-out review recorded'
    END AS codex_closeout_note,
    CASE WHEN v.deepseek_closeout_real IS NOT NULL THEN 'measured' WHEN bd.unread > 0 THEN 'incomplete' ELSE 'not run' END AS deepseek_closeout_state,
    CASE
      WHEN v.deepseek_closeout_real IS NOT NULL THEN NULL
      WHEN bd.unread > 0 THEN format('%d of %d briefs read; unread: %s', bd.briefs - bd.unread, bd.briefs, IFNULL(bd.unread_prs, 'a review of the whole train'))
      WHEN COALESCE(t.released_at, unixepoch('now', 'subsec')) < p.deepseek_from THEN 'did not exist before 0.5.13 (#848)'
      WHEN COALESCE(t.released_at, unixepoch('now', 'subsec')) < p.deepseek_closeout_from THEN '#891: parked'
      WHEN t.released_at IS NULL THEN 'the close-out has not run yet'
      ELSE 'no close-out review recorded'
    END AS deepseek_closeout_note,
    if(k.train_issue IS NULL AND (ks.first_at IS NULL OR t.started_at < ks.first_at), NULL, IFNULL(k.fixed_in_ride, 0)) AS known_issues_fixed_in_ride,
    if(k.train_issue IS NULL AND (ks.first_at IS NULL OR t.started_at < ks.first_at), NULL, IFNULL(k.left_known, 0)) AS known_issues_left,
    rl.exception_session_pct AS prod_exception_session_pct,
    rl.new_error_types AS prod_new_error_types,
    CASE
      WHEN rl.train_issue IS NULL THEN 'not run'
      WHEN t.released_at IS NOT NULL AND CAST(rl.read_until - t.released_at AS INTEGER) >= 7 * 86400 - 60 THEN 'measured'
      ELSE 'window open'
    END AS prod_reliability_state,
    CASE
      WHEN rl.train_issue IS NOT NULL THEN rl.detail
      WHEN t.released_at IS NULL THEN 'not released yet'
      WHEN t.released_at < p.reliability_from THEN 'released before the team was marked in PostHog (#589)'
      ELSE 'no reading recorded yet'
    END AS prod_reliability_note,
    CASE
      WHEN NOT IFNULL(pw.watched, FALSE) THEN 'not run'
      WHEN pw.open THEN 'window open'
      WHEN NOT pw.counted THEN 'partly watched'
      ELSE 'measured'
    END AS prod_availability_state,
    if(pw.counted, IFNULL(o.outages, 0), NULL) AS prod_outages,
    if(pw.counted, ROUND(o.mttr_min, 1), NULL) AS prod_mttr_min,
    ROW_NUMBER() OVER (PARTITION BY t.repo ORDER BY t.started_at, t.train_issue) AS rn
  FROM _scorecard_trains AS t
  LEFT JOIN _scorecard_rounds AS r USING (repo, train_issue)
  LEFT JOIN _scorecard_reviewers AS v USING (repo, train_issue)
  LEFT JOIN _scorecard_train_run AS tr USING (repo, train_issue)
  LEFT JOIN _scorecard_static AS s USING (repo, train_issue)
  LEFT JOIN _scorecard_coverage AS c USING (repo, train_issue)
  LEFT JOIN _scorecard_nightly AS n USING (repo, train_issue)
  LEFT JOIN _scorecard_crap AS cr USING (repo, train_issue)
  LEFT JOIN _scorecard_compute AS cm USING (repo, train_issue)
  LEFT JOIN _scorecard_sizes AS sz USING (repo, train_issue)
  LEFT JOIN _scorecard_manual AS m ON m.repo = t.repo AND m.line = regexp_extract(t.version, '^(\d+\.\d+\.\d+)\.0$')
  LEFT JOIN _scorecard_briefs AS bc ON bc.repo = t.repo AND bc.train_issue = t.train_issue AND bc.reviewer = 'codex close-out'
  LEFT JOIN _scorecard_briefs AS bd ON bd.repo = t.repo AND bd.train_issue = t.train_issue AND bd.reviewer = 'deepseek_agentic close-out'
  LEFT JOIN _scorecard_known_filed AS k ON k.repo = t.repo AND k.train_issue = t.train_issue
  LEFT JOIN _scorecard_reliability AS rl ON rl.repo = t.repo AND rl.train_issue = t.train_issue
  LEFT JOIN _scorecard_probe_window AS pw ON pw.repo = t.repo AND pw.train_issue = t.train_issue
  LEFT JOIN _scorecard_outages AS o ON o.repo = t.repo AND o.train_issue = t.train_issue
  LEFT JOIN _scorecard_policy AS p ON p.repo = t.repo
  LEFT JOIN _scorecard_known_since AS ks ON ks.repo = t.repo
)
-- LAST_VALUE(x IGNORE NULLS) OVER the trains before: newest_nonnull(b.x, b.rn) over the rows b joined before f.
SELECT
  f.train_issue, f.train_url, f.started_at, f.cars, f.merged, f.released_once, f.release_version, f.first_version, f.last_version,
  f.released, f.released_at, f.manual_releases_after, f.coverage_lines_pct, f.coverage_branches_pct, f.coverage_run_id, f.coverage_at,
  f.coverage_source, f.coverage_state, f.coverage_note, f.coverage_changed_lines_pct, f.coverage_changed_branches_pct, f.type_checked_pct,
  f.tsc_errors, f.tsc_strict_errors, f.crap_over_30, f.crap_run_id, f.crap_run_at, f.crap_source,
  f.eslint_findings, f.eslint_reported, f.eslint_rules_held, f.sonarjs_findings, f.duplicated_lines, f.duplication_pct, f.files_over_800_lines,
  f.complexity_max, f.cognitive_max, f.cognitive_p90, f.unused_exports, f.cycle_imports, f.osv_critical, f.osv_high, f.semgrep_findings,
  f.semgrep_error, f.semgrep_warning, f.semgrep_info, f.dependabot_open, f.outdated_major, f.static_tools, f.static_tools_not_run,
  f.static_tools_not_run_names, f.static_other_tools, f.static_run_id, f.static_run_at, f.static_run_of, f.dev_time_per_car_min, f.dev_time_min, f.dev_time_cars,
  f.median_release_time_min, f.rounds_per_car, f.compute_runs, f.compute_cost_usd, f.compute_unpriced_runs, f.sized_cars,
  f.median_bare_code_lines_per_car, f.median_code_lines_per_car, f.median_total_lines_per_car, f.large_cars_pct, f.large_cap_min, f.large_cap_max,
  f.sonnet_real, f.sonnet_false, f.sonnet_precision, f.gemini_real, f.gemini_false, f.gemini_precision,
  f.gemini_toolless_real, f.gemini_toolless_false, f.gemini_toolless_precision, f.codex_real, f.codex_false, f.codex_precision,
  f.deepseek_real, f.deepseek_false, f.deepseek_precision, f.codex_closeout_real, f.codex_closeout_false, f.codex_closeout_precision,
  f.deepseek_closeout_real, f.deepseek_closeout_false, f.deepseek_closeout_precision, f.sonnet_state, f.sonnet_note, f.gemini_state,
  f.gemini_note, f.gemini_toolless_state, f.gemini_toolless_note, f.codex_state, f.codex_note, f.deepseek_state, f.deepseek_note,
  f.codex_closeout_state, f.codex_closeout_note, f.deepseek_closeout_state, f.deepseek_closeout_note, f.known_issues_fixed_in_ride,
  f.known_issues_left, f.prod_exception_session_pct, f.prod_new_error_types, f.prod_reliability_state, f.prod_reliability_note,
  f.prod_availability_state, f.prod_outages, f.prod_mttr_min,
  f.manual_releases_after > newest_nonnull(b.manual_releases_after, b.rn) AS manual_releases_after_worse,
  f.coverage_lines_pct < newest_nonnull(b.coverage_lines_pct, b.rn) AS coverage_lines_pct_worse,
  f.coverage_branches_pct < newest_nonnull(b.coverage_branches_pct, b.rn) AS coverage_branches_pct_worse,
  f.type_checked_pct < newest_nonnull(b.type_checked_pct, b.rn) AS type_checked_pct_worse,
  f.tsc_errors > newest_nonnull(b.tsc_errors, b.rn) AS tsc_errors_worse,
  f.tsc_strict_errors > newest_nonnull(b.tsc_strict_errors, b.rn) AS tsc_strict_errors_worse,
  f.crap_over_30 > newest_nonnull(b.crap_over_30, b.rn) AS crap_over_30_worse,
  f.eslint_findings > newest_nonnull(b.eslint_findings, b.rn) AS eslint_findings_worse,
  f.sonarjs_findings > newest_nonnull(b.sonarjs_findings, b.rn) AS sonarjs_findings_worse,
  f.duplicated_lines > newest_nonnull(b.duplicated_lines, b.rn) AS duplicated_lines_worse,
  f.duplication_pct > newest_nonnull(b.duplication_pct, b.rn) AS duplication_pct_worse,
  f.files_over_800_lines > newest_nonnull(b.files_over_800_lines, b.rn) AS files_over_800_lines_worse,
  f.complexity_max > newest_nonnull(b.complexity_max, b.rn) AS complexity_max_worse,
  f.cognitive_max > newest_nonnull(b.cognitive_max, b.rn) AS cognitive_max_worse,
  f.cognitive_p90 > newest_nonnull(b.cognitive_p90, b.rn) AS cognitive_p90_worse,
  f.unused_exports > newest_nonnull(b.unused_exports, b.rn) AS unused_exports_worse,
  f.cycle_imports > newest_nonnull(b.cycle_imports, b.rn) AS cycle_imports_worse,
  f.osv_critical > newest_nonnull(b.osv_critical, b.rn) AS osv_critical_worse,
  f.osv_high > newest_nonnull(b.osv_high, b.rn) AS osv_high_worse,
  f.semgrep_findings > newest_nonnull(b.semgrep_findings, b.rn) AS semgrep_findings_worse,
  f.semgrep_error > newest_nonnull(b.semgrep_error, b.rn) AS semgrep_error_worse,
  f.semgrep_warning > newest_nonnull(b.semgrep_warning, b.rn) AS semgrep_warning_worse,
  f.semgrep_info > newest_nonnull(b.semgrep_info, b.rn) AS semgrep_info_worse,
  f.static_tools_not_run > newest_nonnull(b.static_tools_not_run, b.rn) AS static_tools_not_run_worse,
  f.dev_time_per_car_min > newest_nonnull(b.dev_time_per_car_min, b.rn) AS dev_time_per_car_min_worse,
  f.median_release_time_min > newest_nonnull(b.median_release_time_min, b.rn) AS median_release_time_min_worse,
  f.rounds_per_car > newest_nonnull(b.rounds_per_car, b.rn) AS rounds_per_car_worse,
  f.median_bare_code_lines_per_car > newest_nonnull(b.median_bare_code_lines_per_car, b.rn) AS median_bare_code_lines_per_car_worse,
  f.large_cars_pct > newest_nonnull(b.large_cars_pct, b.rn) AS large_cars_pct_worse,
  f.sonnet_precision < newest_nonnull(b.sonnet_precision, b.rn) AS sonnet_precision_worse,
  f.gemini_precision < newest_nonnull(b.gemini_precision, b.rn) AS gemini_precision_worse,
  f.gemini_toolless_precision < newest_nonnull(b.gemini_toolless_precision, b.rn) AS gemini_toolless_precision_worse,
  f.codex_precision < newest_nonnull(b.codex_precision, b.rn) AS codex_precision_worse,
  f.deepseek_precision < newest_nonnull(b.deepseek_precision, b.rn) AS deepseek_precision_worse,
  f.codex_closeout_precision < newest_nonnull(b.codex_closeout_precision, b.rn) AS codex_closeout_precision_worse,
  f.deepseek_closeout_precision < newest_nonnull(b.deepseek_closeout_precision, b.rn) AS deepseek_closeout_precision_worse,
  -- Reliability: only a whole window is marked, and only a whole window is compared with.
  if(f.prod_reliability_state = 'measured', f.prod_exception_session_pct > newest_nonnull(if(b.prod_reliability_state = 'measured', b.prod_exception_session_pct, NULL), b.rn), NULL) AS prod_exception_session_pct_worse,
  if(f.prod_reliability_state = 'measured', f.prod_new_error_types > newest_nonnull(if(b.prod_reliability_state = 'measured', b.prod_new_error_types, NULL), b.rn), NULL) AS prod_new_error_types_worse,
  f.repo
FROM figures AS f
LEFT JOIN figures AS b ON b.repo = f.repo AND b.rn < f.rn
GROUP BY f.repo, f.rn
