-- twin of quality/views/reviewer_discounts.sql bafb9757f99a
CREATE VIEW reviewer_discounts AS
SELECT column1 AS name, column2 AS reviewer, column3 AS model, column4 AS factor, column5 AS valid_from, column6 AS valid_until
FROM (
  VALUES
    ('gemini-3.1-pro-50-off-2026', 'gemini', 'gemini-3.1-pro-preview', 0.5, NULL, '2026-12-31'),
    ('gemini-4-argon-50-off-launch', 'gemini', 'gemini-4-argon', 0.5, '2026-10-14', '2026-11-30')
)
