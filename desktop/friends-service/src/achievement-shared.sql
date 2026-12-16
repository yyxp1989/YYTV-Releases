SELECT candidate.value AS account
FROM json_each(?1) candidate
WHERE EXISTS(
  SELECT 1 FROM finished mine
  JOIN finished peer ON peer.thread=mine.thread AND peer.viewer<>candidate.value
  JOIN threads t ON t.id=mine.thread
  JOIN members m ON m.scope=t.scope AND m.account=candidate.value
  JOIN members other ON other.scope=t.scope AND other.account=peer.viewer
  JOIN friendships f ON f.lo=min(candidate.value,peer.viewer) AND f.hi=max(candidate.value,peer.viewer)
  WHERE mine.viewer=candidate.value AND mine.id>other.joined_finished AND peer.id>m.joined_finished
    AND NOT EXISTS(SELECT 1 FROM blocks
      WHERE (owner=candidate.value AND blocked=peer.viewer) OR (owner=peer.viewer AND blocked=candidate.value))
)
