CREATE TABLE IF NOT EXISTS achievement_visibility (
  account TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  visible INTEGER NOT NULL CHECK(visible IN (0,1)),
  featured TEXT
);
CREATE TABLE IF NOT EXISTS achievement_awards (
  account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  badge TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY(account,badge)
);
CREATE INDEX IF NOT EXISTS achievement_awards_recent ON achievement_awards(account,at DESC);
