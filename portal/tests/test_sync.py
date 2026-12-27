"""All names here are made up."""

import re
import sqlite3
from datetime import date, datetime
from pathlib import Path
from types import SimpleNamespace

import pytest
from openpyxl import Workbook

import sync_to_db
from make_sample_data import make_sample, teams_sql, write_log
from sync.checks import find_issues
from sync.database import DatabaseError, WranglerDatabase
from sync.google import FILES, FOLDER, SHEET, XLSX, download_logs, read_config
from sync.parser import TeamInfo, WorkbookError, match_team, organization_from_filename, parse_folder, parse_logs, read_date, read_minutes, source_id
from sync.planner import STATE_QUERIES, build_plan, insert

TODAY = date(2025, 12, 31)
LOG = "NORTH VOLUNTEER LOG - 2025.xlsx"
TEAMS = [("NORTH", "Team 1", "Translation"), ("SOUTH", "Team 1", "Spoken English")]
VALID = [TeamInfo(f"{team[0]}/TEAM1", *team) for team in TEAMS]
D1, D2, D3 = (datetime(2025, 1, day) for day in (5, 12, 19))


@pytest.fixture
def folder(tmp_path):
    path = tmp_path / "logs"
    path.mkdir()
    return path


def test_migrating_keeps_volunteers_teams_and_hours():
    connection = sqlite3.connect(":memory:")
    connection.execute("PRAGMA foreign_keys = ON")
    *before, managed_teams = sorted((Path(__file__).parent.parent / "migrations").glob("*.sql"))[:4]
    for path in before:
        connection.executescript(path.read_text())
    connection.executescript("""
        INSERT INTO teams VALUES ('t1', 'North', 'Team - 1', 'Art', 'NORTH', 'TEAM1');
        INSERT INTO people VALUES ('p1', 'Asha Demo', 'asha demo');
        INSERT INTO hours VALUES ('k', 'LOG', 'Team - 1', 'B3', 'p1', 't1', '2025-01-05', 60);
        INSERT INTO issues VALUES (1, 'LOG', 'Team - 1', 'B3', 'minutes', 'm', 't1', NULL);
        INSERT INTO volunteers VALUES ('v1', 'Asha Demo', 'asha demo', 'a@example.com', '', 'north', 'team 1', 1, 'then', 'me'),
                                      ('v2', 'Ravi Demo', 'ravi demo', '', '', 'NORTH', 'Other', 1, 'then', 'me');""")
    connection.executescript(managed_teams.read_text())
    assert connection.execute("SELECT id, student_email, team_id FROM volunteers ORDER BY id").fetchall() == [("v1", "a@example.com", "t1"), ("v2", "", None)]
    assert connection.execute("SELECT organization, name, activity FROM team_list").fetchall() == [("North", "Team - 1", "Art")]
    assert connection.execute("SELECT h.team_id, i.team_id FROM hours h, issues i").fetchall() == [("t1", "t1")]
    assert connection.execute("PRAGMA foreign_key_check").fetchall() == []
    with pytest.raises(sqlite3.IntegrityError):  # the references survived the renames
        connection.execute("UPDATE volunteers SET team_id = 'nope'")


@pytest.fixture
def db():
    connection = sqlite3.connect(":memory:")
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    for path in sorted((Path(__file__).parent.parent / "migrations").glob("*.sql")):
        connection.executescript(path.read_text())
    connection.executescript(teams_sql(TEAMS))
    return connection


def log(folder, headers, *rows, tab="Team 1", name=LOG):
    write_log(folder / name, {tab: (headers, list(rows))})


def parse(folder):
    return parse_folder(folder, VALID, TODAY)


def sync(folder, db):
    state = {k: [dict(r) for r in db.execute(q)] for k, q in STATE_QUERIES.items()}
    parsed = parse_folder(folder, [TeamInfo(**t) for t in state["teams"]], TODAY)
    plan = build_plan(parsed, state, "2025-12-31 00:00:00")
    db.executescript("\n".join(plan.statements))
    return parsed, plan


def messages(plan):
    return " / ".join(p.message for p in plan.issues)


def total(db):
    return db.execute("SELECT coalesce(sum(minutes), 0) FROM hours").fetchone()[0]


# --- reading spreadsheets ---

def test_reads_minutes_and_tidies_names(folder):
    log(folder, ["  asha   demo ", "Ravi Demo", "Notes"], (D1, 60, "45", "x"), (45669, 30, None, "y"), (D3, 0, " ", None))
    parsed = parse(folder)
    assert [(r.name, r.date, r.minutes, r.cell) for r in parsed.rows] == [
        ("Asha Demo", "2025-01-05", 60, "B3"), ("Ravi Demo", "2025-01-05", 45, "C3"), ("Asha Demo", "2025-01-12", 30, "B4")]
    assert parsed.problems == []


@pytest.mark.parametrize("bad", ["30 mins late", "1:30", "45-60 min", "1/2 hour", -30, True, datetime(2025, 1, 1)])
def test_unusable_minutes_are_reported(folder, bad):
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, bad, 60))
    parsed = parse(folder)
    assert len(parsed.rows) == 1 and len(parsed.problems) == 1
    assert "Asha Demo" in parsed.problems[0].message


@pytest.mark.parametrize("text, minutes", [
    ("30 mins", 30), ("45min.", 45), (" 60  Minutes", 60), ("1 hr", 60), ("1.5 hours", 90), ("1h30m", 90),
    ("1 hour and 15 minutes", 75), ("2 hrs, 5 min", 125), ("60", 60), ("0 min", 0), ("", None), ("min", None), ("nan", None), ("an hour", None)])
def test_reads_clear_units(text, minutes):
    assert read_minutes(text) == minutes


def test_text_with_units_is_counted_and_listed(folder):
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, "30 mins", "0 min"))
    parsed = parse(folder)
    assert [r.minutes for r in parsed.rows] == [30]
    assert len(parsed.interpreted) == 1 and not parsed.problems


@pytest.mark.parametrize("text", ["July 19, '26", "july 19,'26", "Jul 19 ,'26 ", "Jul 19   ,'26", "July 19:,'26", "Jul. 19, 2026", "July 19 2026", "July 19, ’26", "7/19/2026", "07/19/26", "7-19-2026", " 7 / 19 / 2026 "])
def test_reads_dates_typed_as_text(text):
    assert read_date(text) == date(2026, 7, 19)


@pytest.mark.parametrize("text", ["19/7/2026", "7/19", "7/19-2026", "7/19/206", "2/30/2026", "July 19", "July 2026", "July 1926", "Ju 19, 2026", "Julius 19, 2026", "Feb 30, 2026", "July 19, 206", "July 19-20, 2026", "19", ""])
def test_unclear_dates_are_not_guessed(text):
    assert read_date(text) is None


def test_the_month_comes_first():
    assert read_date("2/8/2026") == date(2026, 2, 8)


def test_hours_on_written_dates_are_counted(folder):
    write_log(folder / LOG, {"Team 1": (["Asha Demo"], [("Jan 5,'25", 60), ("January 12, 2025", 30), ("1/19/2025", 45), ("1/26/0205", 60)])})
    parsed = parse_folder(folder, VALID, TODAY)
    assert [(r.date, r.minutes) for r in parsed.rows] == [("2025-01-05", 60), ("2025-01-12", 30), ("2025-01-19", 45)]
    assert [p.cell for p in parsed.problems] == ["A6"]  # a mistyped year


def test_other_lost_data_is_reported(folder):
    log(folder, ["Asha Demo", None, "Notes", "Late Demo"],
        (D1, 60, 30, "", 45), (None, 60, None, "", None), ("Jan 5", 60, None, "", None), (datetime(1925, 1, 5), 60), (D2, "=30+30"))
    messages = " / ".join(p.message for p in parse(folder).problems)
    for expected in ("no student name", "Late Demo", "missing", "'Jan 5'", "1925", "formula"):
        assert expected in messages


def test_unreadable_or_empty_workbooks_stop_the_sync(folder):
    with pytest.raises(WorkbookError, match="No volunteer logs"):
        parse(folder)
    (folder / LOG).write_bytes(b"not a workbook")
    with pytest.raises(WorkbookError, match="Could not open"):
        parse(folder)
    log(folder, ["Asha Demo"], (D1, None))
    assert "no hours have been entered" in parse(folder).warnings[0].message
    write_log(folder / LOG, {"Sheet1": ([], [(1, 2)])})
    with pytest.raises(WorkbookError, match="does not look like"):
        parse(folder)


def test_columns_and_text_found_in_real_logs(folder):
    log(folder, ["Asha Demo", "Classtime (5-6 )", "Count", "Notes", "Teachers"],
        (D1, 60, "5-6", 7, None, "T"), (None, "Holiday"), (D2, "Absent"), ("1/12 to 1/16", "No class", None, None, "week off"))
    parsed = parse(folder)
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
        parse(folder)
    assert source_id(Path("NORTH  Volunteer Log - 2025 (12).xlsx")) == "NORTH VOLUNTEER LOG - 2025"


def test_team_uses_the_workbooks_organization(folder):
    log(folder, ["Asha Demo"], (D1, 60), name="SOUTH VOLUNTEER LOG - 2025.xlsx")
    assert parse(folder).rows[0].team_id == "SOUTH/TEAM1"


def test_team_matching():
    teams = [TeamInfo(str(n), org, team, "A") for n, (org, team) in enumerate(
        [("N", "STYLE - 1"), ("N", "STYLE - 10"), ("X", "Same"), ("Y", "Same"), ("X", "Only")])]
    assert match_team("style-10", "n", teams) == (teams[1], None)
    assert match_team("Same", "Y", teams) == (teams[3], None)
    assert match_team("Only", "N", teams)[0] == teams[4]  # another organization, but nothing else it could be
    for unclear in ("STYLE", "STYLE 2", "Team STYLE 1", "Same"):
        assert match_team(unclear, "N", teams)[0] is None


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


def test_a_cell_that_becomes_unreadable_stops_counting(folder, db):
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, 60, 60))
    sync(folder, db)
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, "60?", 60))
    parsed, plan = sync(folder, db)
    assert (len(parsed.problems), len(plan.removed), total(db)) == (1, 1, 60)


def test_replacing_minutes_with_a_comment_removes_them(folder, db):
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, 60, 60))
    sync(folder, db)
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, "Absent", 60))
    assert len(sync(folder, db)[1].removed) == 1
    assert total(db) == 60


def test_fixing_a_spelling_combines_the_hours(folder, db):
    log(folder, ["Asha Sample", "Aasha Sample"], (D1, 60, 30))
    assert "Aasha Sample and Asha Sample" not in messages(sync(folder, db)[1])  # same class, same day: two people
    log(folder, ["Asha Sample", "Aasha Sample"], (D1, 60, None), (D2, None, 30))
    assert "Aasha Sample and Asha Sample" in messages(sync(folder, db)[1])
    assert "Aasha Sample and Asha Sample" in messages(sync(folder, db)[1])  # still listed until it is fixed
    log(folder, ["Asha Sample", "Asha Sample"], (D1, 60, None), (D2, None, 30))
    assert "same person" not in messages(sync(folder, db)[1])
    assert [tuple(r) for r in db.execute("SELECT p.name, sum(minutes) FROM hours JOIN people p ON p.id = person_id GROUP BY p.id")] == [("Asha Sample", 90)]
    assert db.execute("SELECT count(*) FROM people").fetchone()[0] == 1  # the old spelling is gone
    assert not sync(folder, db)[1].has_changes


def test_hours_from_an_invalid_team_are_counted_without_one(folder, db):
    log(folder, ["Asha Demo"], (D1, 60), tab="Lotus")
    teams = lambda: [tuple(r) for r in db.execute("SELECT name FROM teams ORDER BY name")]
    before = teams()
    assert "'Lotus' is not a team in the portal" in messages(sync(folder, db)[1])
    assert total(db) == 60 and teams() == before  # nothing was invented
    db.executescript(teams_sql([*TEAMS, ("NORTH", "Lotus", "Art")]))
    plan = sync(folder, db)[1]
    assert (len(plan.changed), messages(plan)) == (1, "")
    assert db.execute("SELECT t.activity FROM hours JOIN teams t ON t.id = team_id").fetchone()[0] == "Art"


def test_unused_teams_are_kept(folder, db):
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, 60, 60))
    sync(folder, db)
    log(folder, ["Asha Demo"], (D1, 60))
    sync(folder, db)
    assert db.execute("SELECT count(*) FROM teams").fetchone()[0] == 2


# --- things that look wrong ---

def found(folder, kind, volunteers=()):
    return [(p.cell, p.message) for p in find_issues(parse(folder), volunteers=volunteers) if p.kind == kind]


def test_names_are_checked_against_the_volunteer_info(folder):
    log(folder, ["Asha Sampl", "Zoya Other", "Kavya Demo", "Kavya Demos"], (D1, 60, 60, 60, None), (D2, None, None, None, 60))
    assert found(folder, "name", ["asha sample", "Kavya Demo", "Kavya Demos"]) == [
        ("B2", "Asha Sampl is spelled asha sample in the volunteer info"), ("C2", "Zoya Other is not in the volunteer info")]


def test_sync_never_changes_volunteer_info(folder, db):
    db.execute("INSERT INTO volunteers VALUES ('v1', 'Asha Demo', 'asha demo', 's@example.com', '', 'NORTH/TEAM1', '2025-01-01', 'x')")
    before = [tuple(r) for r in db.execute("SELECT * FROM volunteers")]
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, 60, 60))
    assert "Ravi Demo is not in the volunteer info" in messages(sync(folder, db)[1])
    log(folder, ["Ravi Demo"], (D1, 60))
    sync(folder, db)
    assert [tuple(r) for r in db.execute("SELECT * FROM volunteers")] == before


def test_names_are_compared_with_other_years(folder, db):
    log(folder, ["Asha Sample"], (D1, 60))
    sync(folder, db)
    (folder / LOG).unlink()
    log(folder, ["Aasha Sample"], (datetime(2026, 1, 4), 30), name="NORTH VOLUNTEER LOG - 2026.xlsx")
    assert "may be the same person" in messages(sync(folder, db)[1])


def test_unusual_minutes(folder):
    log(folder, ["Asha Demo"], *[(datetime(2025, 1, 5 + i), m) for i, m in enumerate([6, 9, 10, 26, 45, 90, 120])])
    assert [cell for cell, _ in found(folder, "minutes")] == ["B3", "B4", "B6", "B9"]


def test_unusual_dates(folder):
    sundays = [datetime(2025, 1, d) for d in (5, 12, 19, 26)] + [datetime(2025, 2, d) for d in (2, 9)]
    log(folder, ["Asha Demo"], *[(d, 60) for d in sundays], (datetime(2025, 2, 17), 60), (datetime(2025, 2, 16), 60))
    (monday, first), (sunday, second) = found(folder, "date")
    assert (monday, sunday) == ("A9", "A10")
    assert "a Monday, but this class is usually on Sunday" in first and "earlier than 2025-02-17" in second


def test_no_usual_weekday_means_no_weekday_issues(folder):
    log(folder, ["Asha Demo"], *[(datetime(2025, 1, d), 60) for d in range(5, 12)])
    assert found(folder, "date") == []


def test_a_repeated_date_is_reported_only_if_someone_is_counted_twice(folder):
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, 60, None), (D1, None, 60), (D2, 60, 60), (D2, 60, 0))
    assert found(folder, "double") == [("A6", "2025-01-12 is on rows 5 and 6, so these are counted more than once: Asha Demo")]


def test_totals_that_miss_rows(folder):
    book = Workbook()
    book.active.title = "Team 1"
    for row in (["TOTAL", 1, 1.5, 60], ["Date:", "Asha Demo", "Ravi Demo", "Zoya Demo"], [D1, 60, 30, 30], [D2, 30, 60, 30]):
        book.active.append(row)
    book.save(folder / LOG)
    assert found(folder, "total") == [("B1", "total for Asha Demo shows 1.00 hours, but the entries add up to 1.50")]


def test_issues_are_saved_and_cleared_when_fixed(folder, db):
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, 6, "60?"))
    sync(folder, db)
    saved = lambda: [tuple(r) for r in db.execute("SELECT i.kind, i.cell, t.name FROM issues i JOIN teams t ON t.id = i.team_id ORDER BY i.id")]
    assert saved() == [("not_counted", "C3", "Team 1"), ("minutes", "B3", "Team 1")]
    assert not sync(folder, db)[1].has_changes
    log(folder, ["Asha Demo", "Ravi Demo"], (D1, 60, 60))
    sync(folder, db)
    assert saved() == []


# --- Google Sheets ---

class FakeGoogle:
    """Answers like the Drive API. files: {id: (name, type, folder id, content)}."""

    def __init__(self, files):
        self.files = files

    def get(self, url, params, timeout):
        reply = lambda status=200, content=b"", **data: SimpleNamespace(status_code=status, content=content, json=lambda: data)
        if url == FILES:
            parent = re.match("'(.+?)' in parents", params["q"])[1]
            inside = [dict(id=i, name=f[0], mimeType=f[1]) for i, f in self.files.items() if f[2] == parent]
            start = int(params.get("pageToken", 0))  # two at a time, to test paging
            return reply(files=inside[start:start + 2], **({"nextPageToken": str(start + 2)} if inside[start + 2:] else {}))
        file_id, _, export = url.removeprefix(FILES + "/").partition("/")
        if file_id not in self.files:
            return reply(404)
        return reply(content=self.files[file_id][3]) if export else reply(mimeType=self.files[file_id][1])


@pytest.fixture
def drive(folder, tmp_path, db):
    """A 2025 folder with one log in a subfolder, and a way to sync it."""
    db.execute("INSERT INTO years VALUES (2025, 'f2025', 1)")
    log(folder, ["Asha Demo"], (D1, 60))
    google = FakeGoogle({"f2025": ("2025", FOLDER, None, b""), "sub": ("Sheets", FOLDER, "f2025", b""),
                         "log1": (" NORTH VOLUNTEER LOG -  2025", SHEET, "sub", (folder / LOG).read_bytes())})

    def run():
        state = {k: [dict(r) for r in db.execute(q)] for k, q in STATE_QUERIES.items()}
        out = tmp_path / "out"
        out.mkdir(exist_ok=True)
        logs = download_logs(google, state["years"], out)
        parsed = parse_logs(out, logs, [TeamInfo(**t) for t in state["teams"]], TODAY)
        plan = build_plan(parsed, state, "2025-12-31 00:00:00", logs)
        db.executescript("PRAGMA foreign_keys = ON;" + "\n".join(plan.statements))
        return plan

    google.sync = run
    return google


def statuses(db):
    return [tuple(r) for r in db.execute("SELECT google_id, status, source FROM logs ORDER BY google_id")]


def test_reads_a_years_folder(drive, db):
    content = drive.files["log1"][3]
    drive.files |= {"copy": ("Copy of NORTH VOLUNTEER LOG - 2025", SHEET, "f2025", content), "other": ("Teams Info", SHEET, "f2025", b""),
                    "excel": ("SOUTH Volunteer Log", XLSX, "f2025", content), "doc": ("volunteer log notes", "application/pdf", "f2025", b"")}
    drive.sync()
    assert total(db) == 60
    assert statuses(db) == [("copy", "skipped", None), ("excel", "skipped", None), ("log1", "read", "NORTH VOLUNTEER LOG - 2025"), ("other", "skipped", None)]
    assert not drive.sync().has_changes


def test_hours_synced_from_files_are_recognized(drive, folder, db):
    sync(folder, db)
    plan = drive.sync()
    assert (plan.added, plan.removed, total(db)) == ([], [], 60)


def test_a_renamed_log_keeps_its_hours(drive, db):
    drive.sync()
    drive.files["log1"] = ("2025 'North' Volunteer Log", *drive.files["log1"][1:])
    plan = drive.sync()
    assert plan.renamed == [("NORTH VOLUNTEER LOG - 2025", "2025 'NORTH' VOLUNTEER LOG")]
    assert (plan.added, plan.removed, total(db)) == ([], [], 60)
    assert not drive.sync().has_changes


def test_a_log_that_disappears_keeps_its_hours_and_is_flagged(drive, db):
    drive.files["log2"] = ("SOUTH VOLUNTEER LOG - 2025", *drive.files["log1"][1:])
    drive.sync()
    moved = drive.files.pop("log1")
    plan = drive.sync()
    assert [p.kind for p in plan.issues] == ["log"] and "NORTH" in messages(plan)
    assert total(db) == 120 and not drive.sync().has_changes
    drive.files["log1"] = moved
    assert messages(drive.sync()) == "" and total(db) == 120
    drive.files["log1"] = ("North hours", *moved[1:])  # no longer named like a log
    assert [p.kind for p in drive.sync().issues] == ["log"] and total(db) == 120
    drive.files["log1"] = moved
    drive.sync()
    # Replaced by a new sheet with the same name: simply the new version of that log.
    drive.files["log3"] = drive.files.pop("log1")
    assert messages(drive.sync()) == "" and total(db) == 120


def test_a_log_without_hours_can_simply_be_moved_out(drive, folder, db):
    log(folder, ["Asha Demo"], (datetime(2024, 1, 7), 60))
    drive.files["old"] = ("EAST VOLUNTEER LOG - 2025", SHEET, "f2025", (folder / LOG).read_bytes())
    assert "2024 date" in messages(drive.sync())
    del drive.files["old"]
    assert messages(drive.sync()) == "" and [s[0] for s in statuses(db)] == ["log1"]
    assert db.execute("SELECT count(*) FROM issues").fetchone()[0] == 0
    assert not drive.sync().has_changes


def test_a_year_that_is_off_is_left_alone(drive, folder, db):
    drive.sync()
    db.executescript("UPDATE years SET active = 0; INSERT INTO years VALUES (2026, 'f2026', 1);")
    log(folder, ["Asha Demo"], (D1, 60), (D2, 60), (datetime(2026, 1, 4), 30), name="NORTH VOLUNTEER LOG - 2026.xlsx")
    drive.files |= {"f2026": ("2026", FOLDER, None, b""), "log26": ("NORTH VOLUNTEER LOG", SHEET, "f2026", (folder / "NORTH VOLUNTEER LOG - 2026.xlsx").read_bytes())}
    del drive.files["log1"]
    plan = drive.sync()
    assert total(db) == 90  # 60 kept from 2025, and only the 2026 row of the new log
    assert "2 rows from 3 to 4 have 2025 dates, but this log is for 2026, so 2 entries were skipped" in messages(plan)
    assert [s[:2] for s in statuses(db)] == [("log1", "read"), ("log26", "read")]


def test_a_folder_that_is_not_shared_stops_the_sync(drive, db):
    drive.sync()
    del drive.files["sub"], drive.files["f2025"]
    with pytest.raises(WorkbookError, match="2025 folder.*shared with the service account"):
        drive.sync()
    assert total(db) == 60


def test_google_settings_are_checked(tmp_path):
    config = tmp_path / "sync.json"
    with pytest.raises(WorkbookError, match="Google settings"):
        read_config(config)
    config.write_text('{"key_file": "/nope.json"}')
    with pytest.raises(WorkbookError, match="key file not found"):
        read_config(config)


# --- the real command, against a real local D1 database ---

def test_command_line_with_local_d1(folder, tmp_path, capsys):
    store = tmp_path / "d1"
    database = WranglerDatabase("local", store)
    database.migrate()
    database.write([teams_sql(TEAMS)])
    run = lambda *extra: sync_to_db.main(["--input-dir", str(folder), "--persist-to", str(store), *extra])
    count = lambda: database.read({"n": "SELECT count(*) AS n FROM hours"})["n"][0]["n"]

    awkward = "O'Brien; DROP TABLE people;-- \"அமுதா\""
    log(folder, [awkward, "Ravi Demo"], *[(datetime(2025, 2, day), 60, 60) for day in range(1, 11)])
    assert run() == 0 and count() == 0  # preview saves nothing
    assert run("--apply", "--yes") == 0 and count() == 20
    assert "அமுதா" in " ".join(p["name"] for p in database.read(STATE_QUERIES)["people"])

    log(folder, [awkward, "Ravi Demo"], (datetime(2025, 2, 1), 60, 60))
    assert run("--apply", "--yes") == 2 and count() == 20  # suspicious mass removal is refused
    assert run("--apply", "--yes", "--allow-removals") == 0 and count() == 2

    with pytest.raises(DatabaseError):  # all or nothing
        database.write([insert("people", id="x", name="Half Saved", name_key="half saved"), "INSERT INTO people (id) VALUES ('y');"])
    assert "Half Saved" not in [p["name"] for p in database.read(STATE_QUERIES)["people"]]
    capsys.readouterr()


def test_sample_data_shows_a_few_issues(tmp_path, db):
    make_sample(tmp_path / "sample", weeks=3)
    db.executescript((tmp_path / "sample/teams.sql").read_text())
    parsed = sync(tmp_path / "sample", db)[0]
    assert parsed.rows and {p.kind for p in find_issues(parsed)} == {"not_counted", "minutes", "text"}
