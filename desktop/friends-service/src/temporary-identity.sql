-- Only the unbound placeholder owned by this session can be retired.
-- Older migrated accounts may have no credentials but still own social data.
SELECT 1 FROM accounts a
WHERE a.id=?1 AND a.email IS NULL AND a.password IS NULL
  AND EXISTS (SELECT 1 FROM scopes WHERE id=a.id AND kind='direct')
  AND NOT EXISTS (SELECT 1 FROM account_links WHERE account=a.id)
  AND NOT EXISTS (SELECT 1 FROM members WHERE account=a.id AND scope<>a.id)
  AND NOT EXISTS (SELECT 1 FROM members WHERE scope=a.id AND account<>a.id)
  AND NOT EXISTS (SELECT 1 FROM threads WHERE scope=a.id)
  AND NOT EXISTS (SELECT 1 FROM achievement_awards WHERE account=a.id)
  AND NOT EXISTS (SELECT 1 FROM achievement_totals WHERE account=a.id)
