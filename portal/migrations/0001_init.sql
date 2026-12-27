-- Volunteer hours. The spreadsheet sync owns imported_hours; the portal owns
-- hour_corrections and manual_hours. Neither writes to the other's tables, so a
-- sync can never overwrite an admin's change. Read totals from effective_hours.

CREATE TABLE people (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  birth_month TEXT CHECK (birth_month IS NULL OR birth_month GLOB '[12][0-9][0-9][0-9]-[01][0-9]'),
  -- Set when one name may belong to two different students.
  needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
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

-- Every spelling seen in a spreadsheet, and who it means. Merging two people
-- repoints their aliases. An alias with a team_id applies to that team only,
-- which is how two students with the same name are told apart.
CREATE TABLE person_aliases (
  name_key TEXT NOT NULL,
  team_id TEXT REFERENCES teams (id),
  person_id TEXT NOT NULL REFERENCES people (id)
);
CREATE UNIQUE INDEX person_aliases_scope ON person_aliases (name_key, ifnull(team_id, ''));
CREATE INDEX person_aliases_person ON person_aliases (person_id);

CREATE TABLE import_runs (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sources TEXT NOT NULL,
  added INTEGER NOT NULL,
  changed INTEGER NOT NULL,
  removed INTEGER NOT NULL,
  problems INTEGER NOT NULL
);

CREATE TABLE imported_hours (
  row_key TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  tab TEXT NOT NULL,
  cell TEXT NOT NULL,
  source_name TEXT NOT NULL,
  person_id TEXT NOT NULL REFERENCES people (id),
  team_id TEXT NOT NULL REFERENCES teams (id),
  service_date TEXT NOT NULL CHECK (service_date IS date(service_date)),
  minutes REAL NOT NULL CHECK (minutes > 0),
  -- Set when the row disappears from the spreadsheet; the row is kept.
  removed_at TEXT,
  last_run_id TEXT NOT NULL REFERENCES import_runs (id)
);
CREATE INDEX imported_hours_person ON imported_hours (person_id, service_date);
CREATE INDEX imported_hours_team ON imported_hours (team_id, service_date);
CREATE INDEX imported_hours_source ON imported_hours (source);

CREATE TABLE hour_corrections (
  row_key TEXT PRIMARY KEY REFERENCES imported_hours (row_key),
  minutes REAL NOT NULL CHECK (minutes >= 0),
  -- What the spreadsheet said when the correction was made.
  original_minutes REAL NOT NULL,
  reason TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE manual_hours (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  team_id TEXT NOT NULL REFERENCES teams (id),
  service_date TEXT NOT NULL CHECK (service_date IS date(service_date)),
  minutes REAL NOT NULL CHECK (minutes > 0),
  reason TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX manual_hours_person ON manual_hours (person_id, service_date);

CREATE TABLE change_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT
);

-- The hours that count. needs_review = 1 when the spreadsheet row changed or
-- disappeared after an admin corrected it.
CREATE VIEW effective_hours AS
SELECT
  i.row_key AS id, 'spreadsheet' AS origin, i.person_id, i.team_id, i.service_date,
  coalesce(c.minutes, i.minutes) AS minutes,
  c.row_key IS NOT NULL AS corrected,
  c.row_key IS NOT NULL AND (i.removed_at IS NOT NULL OR i.minutes <> c.original_minutes) AS needs_review
FROM imported_hours i
LEFT JOIN hour_corrections c ON c.row_key = i.row_key
WHERE (i.removed_at IS NULL OR c.row_key IS NOT NULL) AND coalesce(c.minutes, i.minutes) > 0
UNION ALL
SELECT id, 'manual', person_id, team_id, service_date, minutes, 0, 0 FROM manual_hours;
