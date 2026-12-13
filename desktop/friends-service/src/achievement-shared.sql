SELECT EXISTS(
  SELECT 1 FROM finished mine
  JOIN finished peer ON peer.thread=mine.thread AND peer.viewer<>?1
  JOIN threads t ON t.id=mine.thread
  JOIN members m ON m.scope=t.scope AND m.account=?1
  JOIN members other ON other.scope=t.scope AND other.account=peer.viewer
  JOIN friendships f ON f.lo=min(?1,peer.viewer) AND f.hi=max(?1,peer.viewer)
  WHERE mine.viewer=?1 AND mine.id>other.joined_finished AND peer.id>m.joined_finished
    AND NOT EXISTS(SELECT 1 FROM blocks WHERE (owner=?1 AND blocked=peer.viewer) OR (owner=peer.viewer AND blocked=?1))
) AS shared
