SELECT a.id,a.public_id,a.name,a.avatar,coalesce(p.bio,'') AS bio
FROM accounts a LEFT JOIN social_profile p ON p.account=a.id
WHERE a.id>?1 AND a.id<>?2 AND coalesce(p.discover,1)=1
  AND a.email IS NOT NULL AND a.password IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM blocks
    WHERE (owner=?2 AND blocked=a.id) OR (owner=a.id AND blocked=?2))
ORDER BY a.id LIMIT ?3
