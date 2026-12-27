-- A copy of the volunteer log spreadsheets, for reporting only. The
-- spreadsheets are the source of truth: this can be rebuilt from them at any
-- time, and only the sync script writes to it.

CREATE TABLE people (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE
);

CREATE TABLE teams (
  id TEXT PRIMARY KEY,
  organization TEXT NOT NULL,
  name TEXT NOT NULL,
  activity TEXT NOT NULL,
  org_key TEXT NOT NULL,
  team_key TEXT NOT NULL,
  UNIQUE (org_key, team_key)
);

CREATE TABLE sync_runs (
  id INTEGER PRIMARY KEY,
  created_at TEXT NOT NULL,
  sources TEXT NOT NULL,
  added INTEGER NOT NULL,
  changed INTEGER NOT NULL,
  removed INTEGER NOT NULL,
  problems INTEGER NOT NULL
);

CREATE TABLE hours (
  row_key TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  tab TEXT NOT NULL,
  cell TEXT NOT NULL,
  person_id TEXT NOT NULL REFERENCES people (id),
  team_id TEXT NOT NULL REFERENCES teams (id),
  service_date TEXT NOT NULL CHECK (service_date IS date(service_date)),
  minutes REAL NOT NULL CHECK (minutes > 0)
);
CREATE INDEX hours_person ON hours (person_id, service_date);
CREATE INDEX hours_team ON hours (team_id, service_date);
CREATE INDEX hours_date ON hours (service_date);
