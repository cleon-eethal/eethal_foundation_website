-- What the translation worksheets need: the Google service account, the ChatGPT
-- account, and the Drive folder that new worksheets go in. Both keys are encrypted
-- with a key made from GOOGLE_CLIENT_SECRET, so a copy of this database cannot use them.
CREATE TABLE translation_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  google_key TEXT NOT NULL,
  google_email TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  chatgpt_key TEXT NOT NULL,
  chatgpt_address TEXT NOT NULL,
  chatgpt_deployment TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);

-- Every worksheet made here, so that a story is not given out twice.
CREATE TABLE worksheets (
  google_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  link TEXT NOT NULL,
  words INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);
