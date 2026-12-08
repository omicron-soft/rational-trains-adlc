-- cost_usd is ALWAYS the list price; a discount applies beside it (cost_effective_usd), never into it. factor 0.5 = half;
-- valid_from NULL: recorded, NOT in force. The rows are gemini-rates.mjs's `discounts` (a test holds them): change both.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.reviewer_discounts` AS
SELECT *
FROM UNNEST([
  STRUCT(
    'gemini-3.1-pro-50-off-2026' AS name,
    'gemini' AS reviewer,
    'gemini-3.1-pro-preview' AS model,
    NUMERIC '0.5' AS factor,
    CAST(NULL AS DATE) AS valid_from,
    DATE '2026-12-31' AS valid_until
  ),
  STRUCT(
    'gemini-4-argon-50-off-launch' AS name,
    'gemini' AS reviewer,
    'gemini-4-argon' AS model,
    NUMERIC '0.5' AS factor,
    DATE '2026-10-14' AS valid_from,
    DATE '2026-11-30' AS valid_until
  )
])
