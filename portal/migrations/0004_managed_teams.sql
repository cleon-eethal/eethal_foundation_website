-- Admins now manage organizations and teams in the portal. Hours and volunteers
-- point at that list, so a name that is not on it cannot be stored. Hours from a
-- tab that matches no team are still counted, without a team.
--
-- Volunteer teams that do not match a team by name become blank here.

CREATE TABLE organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE
);
INSERT INTO organizations SELECT lower(hex(randomblob(16))), min(organization), org_key FROM teams GROUP BY org_key;

CREATE TABLE new_teams (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations (id),
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  activity TEXT NOT NULL,
  UNIQUE (organization_id, name_key)
);
INSERT INTO new_teams SELECT t.id, o.id, t.name, t.team_key, t.activity FROM teams t JOIN organizations o ON o.name_key = t.org_key;

CREATE TABLE new_hours (
  row_key TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  tab TEXT NOT NULL,
  cell TEXT NOT NULL,
  person_id TEXT NOT NULL REFERENCES people (id),
  team_id TEXT REFERENCES new_teams (id),
  service_date TEXT NOT NULL CHECK (service_date IS date(service_date)),
  minutes REAL NOT NULL CHECK (minutes > 0)
);
INSERT INTO new_hours SELECT row_key, source, tab, cell, person_id, team_id, service_date, minutes FROM hours;

CREATE TABLE new_issues (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL,
  tab TEXT NOT NULL,
  cell TEXT NOT NULL,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  team_id TEXT REFERENCES new_teams (id) ON DELETE SET NULL,
  service_date TEXT
);
INSERT INTO new_issues SELECT id, source, tab, cell, kind, message, team_id, service_date FROM issues;

CREATE TABLE new_volunteers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,  -- matches people.name_key
  student_email TEXT NOT NULL DEFAULT '',
  parent_email TEXT NOT NULL DEFAULT '',
  team_id TEXT REFERENCES new_teams (id),
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);
INSERT INTO new_volunteers
  SELECT v.id, v.name, v.name_key, v.student_email, v.parent_email, t.id, v.updated_at, v.updated_by
  FROM volunteers v LEFT JOIN teams t
    ON t.org_key = upper(trim(v.organization)) AND t.team_key = upper(replace(replace(v.team, ' ', ''), '-', ''));

DROP TABLE volunteers;
DROP TABLE issues;
DROP TABLE hours;
DROP TABLE teams;
-- Renaming also updates the references above.
ALTER TABLE new_teams RENAME TO teams;
ALTER TABLE new_hours RENAME TO hours;
ALTER TABLE new_issues RENAME TO issues;
ALTER TABLE new_volunteers RENAME TO volunteers;

CREATE INDEX hours_person ON hours (person_id, service_date);
CREATE INDEX hours_team ON hours (team_id, service_date);
CREATE INDEX hours_date ON hours (service_date);
CREATE INDEX volunteers_team ON volunteers (team_id);

CREATE VIEW team_list AS
  SELECT t.id, t.name, t.name_key, t.activity, o.id AS organization_id, o.name AS organization, o.name_key AS organization_key
  FROM teams t JOIN organizations o ON o.id = t.organization_id;
