-- An existing share caption wins. Only the author's first standalone, visible
-- comment after this share can supply a missing caption. Keep its spoiler flag.
LEFT JOIN notes preview ON preview.seq = (
  SELECT p.seq FROM notes p
  WHERE t.scope=t.author AND t.status IS NOT NULL AND t.text=''
    AND p.thread=t.id AND p.author=t.author AND p.seq>t.seq
    AND p.status IS NULL AND p.reply_to IS NULL AND p.deleted=0 AND p.text<>''
  ORDER BY p.seq LIMIT 1
)
