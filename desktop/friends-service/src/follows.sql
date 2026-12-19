CREATE TABLE social_profile (
  account TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  bio TEXT NOT NULL DEFAULT '', discover INTEGER NOT NULL DEFAULT 1, watching INTEGER NOT NULL DEFAULT 1
);
ALTER TABLE members ADD COLUMN follow_back INTEGER;
CREATE INDEX sessions_by_account ON sessions(account, expires);
CREATE INDEX members_fans ON members(scope,follow_back) WHERE follow_back IS NOT NULL;
INSERT INTO scopes SELECT id,'direct' FROM accounts;
INSERT INTO members(scope,account) SELECT id,id FROM accounts;
INSERT INTO members(scope,account,follow_back)
  SELECT lo,hi,0 FROM friendships UNION ALL SELECT hi,lo,0 FROM friendships;
INSERT OR IGNORE INTO members(scope,account,follow_back)
  SELECT recipient,sender,0 FROM friend_requests WHERE ignored=0;
DELETE FROM friend_requests;
CREATE VIEW social_edges AS
  SELECT account AS viewer,scope AS peer,1 AS following,follow_back AS fan FROM members WHERE follow_back IS NOT NULL
  UNION ALL SELECT incoming.scope,incoming.account,0,1 FROM members incoming
  WHERE incoming.follow_back IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM members outgoing WHERE outgoing.scope=incoming.account AND outgoing.account=incoming.scope);
CREATE TABLE watch_presence (
  session TEXT PRIMARY KEY REFERENCES sessions(digest) ON DELETE CASCADE,
  title TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE VIEW social_people AS
  SELECT a.id,a.public_id,a.name,a.avatar,coalesce(p.bio,'') AS bio,coalesce(p.discover,1) AS discover,
    CASE WHEN coalesce(p.watching,1)=1 THEN (
      SELECT w.title FROM sessions s JOIN watch_presence w ON s.digest=w.session
      WHERE s.account=a.id AND min(s.expires,w.expires)>unixepoch()*1000 ORDER BY w.expires DESC LIMIT 1
    ) END AS watching_title
  FROM accounts a LEFT JOIN social_profile p ON p.account=a.id;
CREATE VIEW social_notes AS SELECT n.thread,n.author,n.seq,n.text,n.at,n.spoiler,n.deleted,n.reply_to,
  CASE WHEN n.status='watching' AND p.watching=0 THEN 'shared' ELSE n.status END AS status
  FROM notes n LEFT JOIN social_profile p ON p.account=n.author;
