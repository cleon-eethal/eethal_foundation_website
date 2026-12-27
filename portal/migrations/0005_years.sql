-- Where the sync looks for volunteer logs: one Google Drive folder per year,
-- managed by admins in the portal.
CREATE TABLE years (
  year INTEGER PRIMARY KEY CHECK (year BETWEEN 2010 AND 2100),
  folder_id TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

-- The sheets found there, written by the sync. A log keeps its google_id when it
-- is renamed, which is how its hours are recognized.
CREATE TABLE logs (
  google_id TEXT PRIMARY KEY,
  year INTEGER NOT NULL REFERENCES years (year) ON DELETE CASCADE,
  name TEXT NOT NULL,
  source TEXT,  -- matches hours.source; empty if it was never read
  status TEXT NOT NULL CHECK (status IN ('read', 'skipped', 'missing')),
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX logs_source ON logs (source);
CREATE INDEX hours_source ON hours (source);
