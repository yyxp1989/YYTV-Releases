CREATE TABLE write_revision (
  id INTEGER PRIMARY KEY CHECK(id=1),
  revision INTEGER NOT NULL CONSTRAINT friends_revision CHECK(revision>=0)
);
INSERT INTO write_revision VALUES(1,0);
