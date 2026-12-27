-- Who may sign in as an admin, by the email address of their Google account.
CREATE TABLE admins (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  added_at TEXT NOT NULL,
  added_by TEXT NOT NULL
);

-- Browsers that are signed in. Only a hash is kept, so a copy of this table
-- cannot be used to sign in. What someone may see is looked up on each request.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX sessions_email ON sessions (email);
