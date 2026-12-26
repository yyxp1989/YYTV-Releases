CREATE TABLE accounts (
  id TEXT PRIMARY KEY, public_id TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  email TEXT UNIQUE, password TEXT, avatar TEXT
);
CREATE TABLE sessions (
  digest TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL, device TEXT NOT NULL, seen INTEGER NOT NULL
);
CREATE INDEX sessions_account ON sessions(account);
CREATE TABLE account_links (
  digest TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('bind','reset')),
  account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, email TEXT NOT NULL,
  proposed TEXT, basis TEXT, session TEXT, expires INTEGER NOT NULL
);
CREATE INDEX links_account ON account_links(account,kind);
CREATE TABLE rate_windows (
  key TEXT PRIMARY KEY, since INTEGER NOT NULL, count INTEGER NOT NULL
);

CREATE TABLE scopes (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('direct','circle'))
);
CREATE TABLE friendships (
  scope TEXT PRIMARY KEY REFERENCES scopes(id) ON DELETE CASCADE,
  lo TEXT NOT NULL REFERENCES accounts(id), hi TEXT NOT NULL REFERENCES accounts(id),
  UNIQUE(lo,hi), CHECK(lo<hi)
);
CREATE TABLE friend_requests (
  sender TEXT NOT NULL REFERENCES accounts(id), recipient TEXT NOT NULL REFERENCES accounts(id),
  at INTEGER NOT NULL, ignored INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(sender,recipient), CHECK(sender<>recipient)
);
CREATE INDEX friend_requests_recipient ON friend_requests(recipient,ignored);
CREATE TABLE blocks (
  owner TEXT NOT NULL REFERENCES accounts(id), blocked TEXT NOT NULL REFERENCES accounts(id),
  PRIMARY KEY(owner,blocked), CHECK(owner<>blocked)
);
CREATE TABLE circles (
  scope TEXT PRIMARY KEY REFERENCES scopes(id) ON DELETE CASCADE,
  public_id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, about TEXT NOT NULL, avatar TEXT,
  approval INTEGER NOT NULL, member_invite INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL
);
CREATE TABLE members (
  scope TEXT NOT NULL REFERENCES scopes(id) ON DELETE CASCADE,
  account TEXT NOT NULL REFERENCES accounts(id),
  role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('owner','admin','member')),
  joined_seq INTEGER NOT NULL DEFAULT 0, joined_finished INTEGER NOT NULL DEFAULT 0, alias TEXT, finished_since INTEGER, tracking INTEGER NOT NULL DEFAULT 0,
  notify_share INTEGER NOT NULL DEFAULT 1, notify_reply INTEGER NOT NULL DEFAULT 1,
  notify_all INTEGER NOT NULL DEFAULT 0, muted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(scope,account)
);
CREATE INDEX members_account ON members(account,scope);
CREATE UNIQUE INDEX one_circle_owner ON members(scope) WHERE role='owner';
CREATE TABLE circle_invites (
  digest TEXT PRIMARY KEY, scope TEXT NOT NULL REFERENCES circles(scope) ON DELETE CASCADE,
  issuer TEXT NOT NULL REFERENCES accounts(id), expires INTEGER NOT NULL
);
CREATE INDEX circle_invites_scope ON circle_invites(scope);
CREATE TABLE circle_requests (
  scope TEXT NOT NULL REFERENCES circles(scope) ON DELETE CASCADE,
  account TEXT NOT NULL REFERENCES accounts(id), at INTEGER NOT NULL, PRIMARY KEY(scope,account)
);
CREATE TABLE circle_offers (
  scope TEXT NOT NULL REFERENCES circles(scope) ON DELETE CASCADE,
  recipient TEXT NOT NULL REFERENCES accounts(id), sender TEXT NOT NULL REFERENCES accounts(id),
  expires INTEGER NOT NULL, PRIMARY KEY(scope,recipient)
);
CREATE INDEX circle_offers_recipient ON circle_offers(recipient,expires);

CREATE TABLE threads (
  id TEXT PRIMARY KEY, scope TEXT NOT NULL REFERENCES scopes(id) ON DELETE CASCADE,
  media_key TEXT NOT NULL, media TEXT NOT NULL, UNIQUE(scope,media_key)
);
CREATE TABLE notes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  author TEXT NOT NULL REFERENCES accounts(id), text TEXT NOT NULL, status TEXT, at INTEGER NOT NULL,
  request_id TEXT NOT NULL, spoiler INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0,
  reply_to TEXT REFERENCES accounts(id), UNIQUE(thread,author,request_id)
);
CREATE INDEX notes_thread ON notes(thread,seq DESC);
CREATE TABLE reads (
  thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE, reader TEXT NOT NULL REFERENCES accounts(id),
  seq INTEGER NOT NULL, PRIMARY KEY(thread,reader)
);
CREATE TABLE finished (
  id INTEGER PRIMARY KEY AUTOINCREMENT, thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  viewer TEXT NOT NULL REFERENCES accounts(id), at INTEGER NOT NULL, UNIQUE(thread,viewer)
);
CREATE TABLE recent_reads (
  account TEXT PRIMARY KEY REFERENCES accounts(id), seq INTEGER NOT NULL
);
CREATE TABLE reactions (
  thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE, account TEXT NOT NULL REFERENCES accounts(id),
  kind TEXT NOT NULL CHECK(kind IN ('want','seen','tracking')), at INTEGER NOT NULL, automatic INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(thread,account,kind)
);
CREATE TABLE deliveries (
  sender TEXT NOT NULL REFERENCES accounts(id), scope TEXT NOT NULL REFERENCES scopes(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(sender,scope,request_id,kind)
);
CREATE INDEX deliveries_at ON deliveries(at);
