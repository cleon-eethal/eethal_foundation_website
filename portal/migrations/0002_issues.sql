-- Things in the spreadsheets that look wrong. Worked out again on every sync,
-- so an issue disappears once its cell is fixed.

CREATE TABLE issues (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL,
  tab TEXT NOT NULL,
  cell TEXT NOT NULL,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  team_id TEXT REFERENCES teams (id),
  service_date TEXT
);
