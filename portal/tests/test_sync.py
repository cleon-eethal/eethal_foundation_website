"""All names here are made up."""

import sqlite3
from datetime import date, datetime
from pathlib import Path

import pytest

import sync_to_db
from make_sample_data import make_sample, write_log, write_teams
from sync.database import DatabaseError, WranglerDatabase
from sync.parser import TeamInfo, WorkbookError, match_team, organization_from_filename, parse_folder, read_minutes, source_id
from sync.planner import STATE_QUERIES, build_plan, insert

TODAY = date(2025, 12, 31)
LOG = "NORTH VOLUNTEER LOG - 2025.xlsx"
TEAMS = [("NORTH", "Team 1", "Translation"), ("SOUTH", "Team 1", "Spoken English")]
D1, D2, D3 = (datetime(2025, 1, day) for day in (5, 12, 19))


@pytest.fixture
def folder(tmp_path):
    path = tmp_path / "logs"
    path.mkdir()
    write_teams(path / "Teams Info - 2025.xlsx", TEAMS)
    return path


@pytest.fixture
def db():
    connection = sqlite3.connect(":memory:")
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.executescript((Path(__file__).parent.parent / "migrations/0001_init.sql").read_text())
    return connection


def log(folder, headers, *rows, tab="Team 1", name=LOG):
    write_log(folder / name, {tab: (headers, list(rows))})


def sync(folder, db):
    parsed = parse_folder(folder, today=TODAY)
    state = {k: [dict(r) for r in db.execute(q)] for k, q in STATE_QUERIES.items()}
    plan = build_plan(parsed, state, "2025-12-31 00:00:00")
    db.executescript("\n".join(plan.statements))
    return parsed, plan


def total(db):
    return db.execute("SELECT coalesce(sum(minutes), 0) FROM effective_hours").fetchone()[0]


# --- reading spreadsheets ---

def test_reads_minutes_and_tidies_names(folder):
    log(folder, ["  asha   demo ", "Ravi Demo", "Notes"], (D1, 60, "45", "x"), (45669, 30, None, "y"), (D3, 0, " ", None))
    parsed = parse_folder(folder, today=TODAY)
    assert [(r.name, r.date, r.minutes, r.cell) for r in parsed.rows] == [
        ("Asha Demo", "2025-01-05", 60, "B3"), ("Ravi Demo", "2025-01-05", 45, "C3"), ("Asha Demo", "2025-01-12", 30, "B4")]
    assert parsed.problems == []


@pytest.mark.parametrize("bad", ["30 mins late", "1:30", "45-60 min", "1/2 hour", -30, True, datetime(2025, 1, 1)])
def test_unusable_minutes_are_reported(folder, bad):
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, bad, 60))
    parsed = parse_folder(folder, today=TODAY)
    assert len(parsed.rows) == 1 and len(parsed.problems) == 1
    assert "Asha Demo" in parsed.problems[0].message


@pytest.mark.parametrize("text, minutes", [
    ("30 mins", 30), ("45min.", 45), (" 60  Minutes", 60), ("1 hr", 60), ("1.5 hours", 90), ("1h30m", 90),
    ("1 hour and 15 minutes", 75), ("2 hrs, 5 min", 125), ("60", 60), ("0 min", 0), ("", None), ("min", None), ("nan", None), ("an hour", None)])
def test_reads_clear_units(text, minutes):
    assert read_minutes(text) == minutes


def test_text_with_units_is_counted_and_listed(folder):
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, "30 mins", "0 min"))
    parsed = parse_folder(folder, today=TODAY)
    assert [r.minutes for r in parsed.rows] == [30]
    assert len(parsed.interpreted) == 1 and not parsed.problems


def test_other_lost_data_is_reported(folder):
    log(folder, ["Asha Demo", None, "Notes", "Late Demo"],
        (D1, 60, 30, "", 45), (None, 60, None, "", None), ("Jan 5", 60, None, "", None), (datetime(1925, 1, 5), 60), (D2, "=30+30"))
    messages = " / ".join(p.message for p in parse_folder(folder, today=TODAY).problems)
    for expected in ("no student name", "Late Demo", "missing", "'Jan 5'", "1925", "formula"):
        assert expected in messages


def test_unreadable_or_empty_workbooks_stop_the_sync(folder):
    with pytest.raises(WorkbookError, match="No volunteer logs"):
        parse_folder(folder)
    (folder / LOG).write_bytes(b"not a workbook")
    with pytest.raises(WorkbookError, match="Could not open"):
        parse_folder(folder)
    log(folder, ["Asha Demo"], (D1, None))
    assert "no hours have been entered" in parse_folder(folder, today=TODAY).warnings[0].message
    write_log(folder / LOG, {"Sheet1": ([], [(1, 2)])})
    with pytest.raises(WorkbookError, match="does not look like"):
        parse_folder(folder)


def test_columns_and_text_found_in_real_logs(folder):
    log(folder, ["Asha Demo", "Classtime (5-6 )", "Count", "Notes", "Teachers"],
        (D1, 60, "5-6", 7, None, "T"), (None, "Holiday"), (D2, "Absent"), ("1/12 to 1/16", "No class", None, None, "week off"))
    parsed = parse_folder(folder, today=TODAY)
    assert [(r.name, r.minutes) for r in parsed.rows] == [("Asha Demo", 60)]
    assert (parsed.problems, parsed.warnings) == ([], [])
    assert [c.message for c in parsed.comments] == ["Holiday", "Absent", "No class"]


def test_organization_from_filename():
    assert organization_from_filename(Path(" NORTH VOLUNTEER LOG -  2025.xlsx")) == "NORTH"
    assert organization_from_filename(Path("2025 Spoken English  Volunteer Log.xlsx")) == "SPOKEN ENGLISH"
    assert organization_from_filename(Path("South Town Volunteer Log 2025.xlsx")) == "SOUTH TOWN"


def test_duplicate_downloads_stop_the_sync(folder):
    log(folder, ["Asha Demo"], (D1, 60))
    log(folder, ["Asha Demo"], (D1, 60), name="NORTH VOLUNTEER LOG - 2025 (1).xlsx")
    with pytest.raises(WorkbookError, match="More than one copy"):
        parse_folder(folder)
    assert source_id(Path("NORTH  Volunteer Log - 2025 (12).xlsx")) == "NORTH VOLUNTEER LOG - 2025"


def test_team_uses_the_workbooks_organization(folder):
    log(folder, ["Asha Demo"], (D1, 60), name="SOUTH VOLUNTEER LOG - 2025.xlsx")
    row = parse_folder(folder, today=TODAY).rows[0]
    assert (row.organization, row.activity) == ("SOUTH", "Spoken English")


def test_team_matching():
    teams = [TeamInfo("N", "STYLE - 1", "A"), TeamInfo("N", "STYLE - 10", "B"), TeamInfo("N", "Arumbu", "C"),
             TeamInfo("X", "Same", "D"), TeamInfo("Y", "Same", "E")]
    assert match_team("style-10", "N", teams) == (teams[1], None)
    assert match_team("Team 1  Arumbu", "N", teams)[0] == teams[2]
    assert match_team("STYLE", "N", teams)[0].activity == "Unknown"  # could be either
    assert match_team("Same", "N", teams)[0].activity == "Unknown"
    assert match_team("STYLE 2", "N", teams)[0].activity == "Unknown"


# --- syncing ---

def test_repeat_sync_changes_nothing(folder, db):
    log(folder, ["Asha Demo", "Asha Demo"], (D1, 60, 60), (D1, 60, 30))
    sync(folder, db)
    assert total(db) == 210
    assert not sync(folder, db)[1].has_changes
    assert total(db) == 210


def test_edits_removals_and_returns(folder, db):
    log(folder, ["Asha Demo"], (D1, 60), (D2, 60))
    sync(folder, db)
    log(folder, ["Asha Demo"], (D1, 45))
    plan = sync(folder, db)[1]
    assert (len(plan.changed), len(plan.removed), total(db)) == (1, 1, 45)
    log(folder, ["Asha Demo"], (D1, 45), (D2, 60))
    sync(folder, db)
    assert total(db) == 105


def test_other_workbooks_are_left_alone(folder, db):
    log(folder, ["Asha Demo"], (D1, 60))
    sync(folder, db)
    (folder / LOG).unlink()
    log(folder, ["Asha Demo"], (datetime(2026, 1, 4), 30), name="NORTH VOLUNTEER LOG - 2026.xlsx")
    assert sync(folder, db)[1].removed == []
    assert total(db) == 90


def test_unreadable_cell_keeps_the_stored_hours(folder, db):
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, 60, 60))
    sync(folder, db)
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, "60?", 60))
    plan = sync(folder, db)[1]
    assert (plan.kept, plan.removed, total(db)) == (1, [], 120)


def test_replacing_minutes_with_a_comment_removes_them(folder, db):
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, 60, 60))
    sync(folder, db)
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, "Absent", 60))
    assert len(sync(folder, db)[1].removed) == 1
    assert total(db) == 60


def test_corrections_survive_and_are_flagged(folder, db):
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, 60, 60), (D2, 60, 60))
    sync(folder, db)
    db.execute("INSERT INTO hour_corrections (row_key, minutes, original_minutes, reason, updated_by) "
               "SELECT row_key, 30, minutes, 'test', 'admin@example.com' FROM imported_hours WHERE cell = 'B3'")
    flagged = "SELECT count(*) FROM effective_hours WHERE needs_review"
    assert (total(db), db.execute(flagged).fetchone()[0]) == (210, 0)
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, 90, 60), (D2, 60, 60))
    assert len(sync(folder, db)[1].corrected) == 1
    assert (total(db), db.execute(flagged).fetchone()[0]) == (210, 1)
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, None, 60), (D2, 60, 60))
    sync(folder, db)
    assert (total(db), db.execute(flagged).fetchone()[0]) == (210, 1)


def test_similar_names_are_suggested_and_merges_stick(folder, db):
    log(folder, ["Asha Sample", "Aasha Sample"], (D1, 60, 30))
    assert sync(folder, db)[1].similar_names == [("Aasha Sample", "Asha Sample")]
    keep, drop = (db.execute("SELECT id FROM people WHERE name = ?", (n,)).fetchone()[0] for n in ("Asha Sample", "Aasha Sample"))
    for table in ("person_aliases", "imported_hours"):
        db.execute(f"UPDATE {table} SET person_id = ? WHERE person_id = ?", (keep, drop))
    db.execute("DELETE FROM people WHERE id = ?", (drop,))
    assert not sync(folder, db)[1].has_changes
    assert db.execute("SELECT count(DISTINCT person_id) FROM effective_hours").fetchone()[0] == 1


def test_same_name_can_be_split_by_team(folder, db):
    write_log(folder / LOG, {"Team 1": (["Asha Demo"], [(D1, 60)]), "Team 2": (["Asha Demo"], [(D1, 30)])})
    sync(folder, db)
    team = db.execute("SELECT id FROM teams WHERE team_key = 'TEAM2'").fetchone()[0]
    db.executescript(insert("people", id="p2", name="Asha Demo") + insert("person_aliases", name_key="asha demo", team_id=team, person_id="p2"))
    sync(folder, db)
    assert db.execute("SELECT sum(minutes) FROM effective_hours WHERE person_id = 'p2'").fetchone()[0] == 30
    assert not sync(folder, db)[1].has_changes


# --- the real command, against a real local D1 database ---

def test_command_line_with_local_d1(folder, tmp_path, capsys):
    store = tmp_path / "d1"
    database = WranglerDatabase("local", store)
    database.migrate()
    run = lambda *extra: sync_to_db.main(["--input-dir", str(folder), "--persist-to", str(store), *extra])
    count = lambda: database.read({"n": "SELECT count(*) AS n FROM imported_hours WHERE removed_at IS NULL"})["n"][0]["n"]

    awkward = "O'Brien; DROP TABLE people;-- \"அமுதா\""
    log(folder, [awkward, "Ravi Demo"], *[(datetime(2025, 2, day), 60, 60) for day in range(1, 11)])
    assert run() == 0 and count() == 0  # preview saves nothing
    assert run("--apply", "--yes") == 0 and count() == 20
    assert "அமுதா" in " ".join(p["name"] for p in database.read(STATE_QUERIES)["people"])

    log(folder, [awkward, "Ravi Demo"], (datetime(2025, 2, 1), 60, 60))
    assert run("--apply", "--yes") == 2 and count() == 20  # suspicious mass removal is refused
    assert run("--apply", "--yes", "--allow-removals") == 0 and count() == 2

    with pytest.raises(DatabaseError):  # all or nothing
        database.write([insert("people", id="x", name="Half Saved"), "INSERT INTO people (id) VALUES ('y');"])
    assert "Half Saved" not in [p["name"] for p in database.read(STATE_QUERIES)["people"]]
    capsys.readouterr()


def test_sample_data_is_clean(tmp_path):
    make_sample(tmp_path / "sample", weeks=3)
    parsed = parse_folder(tmp_path / "sample", today=TODAY)
    assert parsed.rows and not parsed.problems and not parsed.warnings
