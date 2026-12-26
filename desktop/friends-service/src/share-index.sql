SELECT t.id, json_remove(t.media,'$.cover') AS work
FROM threads t WHERE t.scope=?1 AND (?2 OR json_extract(t.media,'$.kind') NOT IN ('book','comic')) AND EXISTS (
  SELECT 1 FROM notes n WHERE n.thread=t.id AND n.author=?1 AND n.status IS NOT NULL AND n.deleted=0
)
