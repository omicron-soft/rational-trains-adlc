-- One row per repository and ruling (#1986), its newest write: the moment v_train_scorecard and reliability.mjs judge by.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.policy_moments_latest` AS
SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo)
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), moment ORDER BY recorded_at DESC) AS rn
  FROM `{{project}}.{{dataset}}.policy_moments`
)
WHERE rn = 1
