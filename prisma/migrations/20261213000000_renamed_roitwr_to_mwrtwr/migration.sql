-- Rename the performance calculation type ROITWR to MWRTWR in the persisted
-- user settings and access settings
UPDATE "Settings"
SET "settings" = jsonb_set(
  "settings",
  '{performanceCalculationType}',
  '"MWRTWR"'
)
WHERE "settings"->>'performanceCalculationType' = 'ROITWR';

UPDATE "Access"
SET "settings" = jsonb_set(
  "settings",
  '{performanceCalculationType}',
  '"MWRTWR"'
)
WHERE "settings"->>'performanceCalculationType' = 'ROITWR';
