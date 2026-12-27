-- Volunteer details, managed by admins in the portal. Unlike everything else
-- here, this is the only copy: the sync reads the names but never changes it,
-- and it cannot be rebuilt from the hour logs.

CREATE TABLE volunteers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,  -- matches people.name_key
  student_email TEXT NOT NULL DEFAULT '',
  parent_email TEXT NOT NULL DEFAULT '',
  organization TEXT NOT NULL DEFAULT '',
  team TEXT NOT NULL DEFAULT '',
  certificate INTEGER NOT NULL DEFAULT 0 CHECK (certificate IN (0, 1)),
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);
