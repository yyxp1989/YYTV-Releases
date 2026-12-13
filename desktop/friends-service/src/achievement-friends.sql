SELECT b.account,b.badge,b.at
FROM achievement_awards b
JOIN friendships f ON f.lo=min(?1,b.account) AND f.hi=max(?1,b.account)
LEFT JOIN achievement_visibility v ON v.account=b.account
WHERE (?2 IS NULL OR b.account=?2) AND coalesce(v.visible,1)=1
  AND NOT EXISTS(SELECT 1 FROM blocks WHERE (owner=?1 AND blocked=b.account) OR (owner=b.account AND blocked=?1))
ORDER BY b.at DESC,b.badge,b.account LIMIT ?3
