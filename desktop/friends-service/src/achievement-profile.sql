SELECT v.featured, t.finished,
  (SELECT count(*) FROM achievement_awards WHERE account=p.id) AS earned
FROM social_people p
LEFT JOIN achievement_visibility v ON v.account=p.id
LEFT JOIN achievement_totals t ON t.account=p.id
WHERE p.id=?2 AND coalesce(v.visible,1)=1
  AND (p.discover=1 OR p.id=?1 OR EXISTS(
    SELECT 1 FROM social_edges e WHERE e.viewer=?1 AND e.peer=p.id AND e.following=1))
  AND NOT EXISTS(SELECT 1 FROM blocks WHERE (owner=?1 AND blocked=p.id) OR (owner=p.id AND blocked=?1))
