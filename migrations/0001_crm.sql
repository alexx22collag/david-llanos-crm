CREATE TABLE workspace (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL);
INSERT INTO workspace VALUES (1, 0);
CREATE TABLE workspace_parts (part INTEGER PRIMARY KEY, data TEXT NOT NULL);
INSERT INTO workspace_parts VALUES (0, '{"version":1,"clients":[],"agenda":[],"resources":[]}');

CREATE TABLE credentials (
  email TEXT PRIMARY KEY, client_id TEXT UNIQUE NOT NULL, hash TEXT NOT NULL,
  must_change INTEGER NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE sessions (key TEXT PRIMARY KEY, email TEXT NOT NULL, client_id TEXT NOT NULL, hash TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX sessions_email ON sessions(email);
CREATE INDEX sessions_expires ON sessions(expires);
CREATE TABLE login_attempts (key TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX login_attempts_expires ON login_attempts(expires);
