#!/usr/bin/env python3
"""Create made-up spreadsheets for trying the sync. No real people.

    venv/bin/python portal/make_sample_data.py portal/data/sample
"""

import random
import sys
from datetime import datetime, timedelta
from pathlib import Path

from openpyxl import Workbook

from sync.parser import team_key

FIRST = "Amudha Bharath Chitra Dinesh Ezhil Gowri Hari Ilango Kavya Mani Nila Oviya".split()
LAST = "Sample Example Demo Testcase".split()
TEAMS = {
    "NORTH VOLUNTEER LOG - 2025": [("NORTH - 1", "Translation"), ("NORTH - 2", "Translation"), ("Spoken English", "Spoken English")],
    "SOUTH VOLUNTEER LOGs - 2025": [("SOUTH - 1", "Translation"), ("SOUTH - 10", "Spoken English")],
}


def write_log(path: Path, tabs: dict[str, tuple[list[str], list[tuple]]]) -> None:
    """tabs: {tab name: (headers from column B, [(date, value, value, ...)])}"""
    book = Workbook()
    book.remove(book.active)
    for tab, (headers, rows) in tabs.items():
        sheet = book.create_sheet(tab)
        sheet.append(["TOTAL HOURS"])
        sheet.append(["Date:", *headers])
        for row in rows:
            sheet.append(list(row))
    book.save(path)


def teams_sql(teams: list[tuple[str, str, str]]) -> str:
    """SQL that puts (organization, team, activity) on the portal's list, for samples and tests."""
    lines = []
    for organization, team, activity in teams:
        key = organization.upper()
        lines.append(f"INSERT OR IGNORE INTO organizations VALUES ('{key}', '{organization}', '{key}');")
        lines.append(f"INSERT OR IGNORE INTO teams (id, organization_id, name, name_key, activity) SELECT '{key}/{team_key(team)}', id, '{team}', '{team_key(team)}', '{activity}' "
                     f"FROM organizations WHERE name_key = '{key}';")
    return "\n".join(lines) + "\n"


def write_master_list(path: Path, volunteers: list[tuple[str, str, str]]) -> None:
    book = Workbook()
    book.active.append(["Student Name", "Student's Email", "Parent email", "Team", "Organization"])
    for name, team, organization in volunteers:
        book.active.append([name, f"{name.lower().replace(' ', '.')}@example.com", None, team, organization])
    book.save(path)


def make_sample(folder: Path, weeks: int = 40) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    rng = random.Random(7)
    people = [f"{first} {last}" for last in LAST for first in FIRST]
    teams = []
    volunteers = []
    for workbook, tabs in TEAMS.items():
        organization = workbook.split(" VOLUNTEER")[0]
        content = {}
        for tab, activity in tabs:
            teams.append((organization, tab, activity))
            students = [people.pop() for _ in range(5)]
            volunteers += [(name, tab, organization) for name in students]
            rows = [(datetime(2025, 1, 12) + timedelta(weeks=week), *[rng.choice([60, 60, 60, 45, 30, None, 0]) for _ in students], "made up")
                    for week in range(weeks)]
            content[tab] = ([*students, "Notes"], rows)
        if organization == "SOUTH":  # a few mistakes, to show the "To fix" page
            rows = content["SOUTH - 10"][1]
            for week, value in enumerate(["60?", "30 mins", 6]):
                rows[week] = (rows[week][0], value, *rows[week][2:])
        write_log(folder / f"{workbook}.xlsx", content)
    (folder / "teams.sql").write_text(teams_sql(teams))
    # For trying the upload in the portal. The sync skips it.
    write_master_list(folder / "Master List 2025.xlsx", volunteers)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    make_sample(Path(sys.argv[1]))
    print(f"Sample spreadsheets written to {sys.argv[1]}")
