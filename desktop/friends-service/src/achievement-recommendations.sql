SELECT DISTINCT t.media
FROM members m JOIN threads t ON t.scope=m.scope
JOIN notes n ON n.thread=t.id
JOIN social_edges e ON e.viewer=?1 AND e.peer=n.author AND e.following=1
WHERE m.account=?1 AND n.author<>?1 AND n.deleted=0 AND n.status IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM blocks WHERE (owner=?1 AND blocked=n.author) OR (owner=n.author AND blocked=?1))
ORDER BY n.seq DESC LIMIT 500
