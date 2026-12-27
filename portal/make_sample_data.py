#!/usr/bin/env python3
"""Create made-up spreadsheets for trying the sync. No real people.

    venv/bin/python portal/make_sample_data.py portal/data/sample
"""

import random
import sys
from datetime import datetime, timedelta
from pathlib import Path

from openpyxl import Workbook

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


def write_teams(path: Path, teams: list[tuple[str, str, str]]) -> None:
    book = Workbook()
    book.active.append(["Organization Name", "Team", "Activity"])
    for team in teams:
        book.active.append(list(team))
    book.save(path)


def make_sample(folder: Path, weeks: int = 40) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    rng = random.Random(7)
    people = [f"{first} {last}" for last in LAST for first in FIRST]
    teams = []
    for workbook, tabs in TEAMS.items():
        organization = workbook.split(" VOLUNTEER")[0]
        content = {}
        for tab, activity in tabs:
            teams.append((organization, tab, activity))
            students = [people.pop() for _ in range(5)]
            rows = [(datetime(2025, 1, 12) + timedelta(weeks=week), *[rng.choice([60, 60, 60, 45, 30, None, 0]) for _ in students], "made up")
                    for week in range(weeks)]
            content[tab] = ([*students, "Notes"], rows)
        write_log(folder / f"{workbook}.xlsx", content)
    write_teams(folder / "Teams Info - 2025.xlsx", teams)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    make_sample(Path(sys.argv[1]))
    print(f"Sample spreadsheets written to {sys.argv[1]}")
