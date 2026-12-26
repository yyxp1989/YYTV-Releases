SELECT b.account,b.badge,b.at
FROM achievement_awards b
JOIN social_people p ON p.id=b.account
LEFT JOIN achievement_visibility v ON v.account=b.account
WHERE coalesce(v.visible,1)=1
  AND ((?2 IS NOT NULL AND b.account=?2 AND (p.discover=1 OR ?1=b.account OR EXISTS(
    SELECT 1 FROM social_edges e WHERE e.viewer=?1 AND e.peer=b.account AND e.following=1)))
    OR (?2 IS NULL AND EXISTS(
    SELECT 1 FROM social_edges e WHERE e.viewer=?1 AND e.peer=b.account AND e.following=1)))
  AND NOT EXISTS(SELECT 1 FROM blocks WHERE (owner=?1 AND blocked=b.account) OR (owner=b.account AND blocked=?1))
ORDER BY b.at DESC,b.badge,b.account LIMIT ?3
