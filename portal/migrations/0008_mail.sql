-- The Gmail account that certificates are sent from. The token is encrypted with a
-- key made from GOOGLE_CLIENT_SECRET, so a copy of this database cannot send email.
CREATE TABLE mail_account (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  email TEXT NOT NULL,
  token TEXT NOT NULL,
  connected_at TEXT NOT NULL,
  connected_by TEXT NOT NULL
);

-- Who is always copied, and the words of the email.
CREATE TABLE mail_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  coordinators TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);

-- Every email sent or tried. A row is written before sending, so that a send that
-- was cut off is never repeated by accident.
CREATE TABLE mail_log (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,  -- matches people.name_key
  first_date TEXT NOT NULL,
  last_date TEXT NOT NULL,
  test INTEGER NOT NULL CHECK (test IN (0, 1)),
  recipients TEXT NOT NULL,
  copied TEXT NOT NULL,
  -- "sending" means that nobody knows whether it arrived
  status TEXT NOT NULL CHECK (status IN ('sending', 'sent', 'failed')),
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);
CREATE INDEX mail_log_name ON mail_log (name_key, first_date);
