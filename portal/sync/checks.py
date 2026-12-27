"""Find entries that were read correctly but look wrong.

Each check should be worth a person's time: nobody can dismiss an issue in the
portal, so a check that is usually a false alarm would bury the real ones.
"""

import difflib
import re
from collections import Counter, defaultdict
from datetime import date

from .parser import HourRow, ParsedLogs, Problem, name_key

# Kinds in the order they are shown, most serious first.
KINDS = {
    "not_counted": "NOT COUNTED: fix these in the spreadsheet",
    "log": "Logs that were not found",
    "double": "Possibly counted twice",
    "name": "Names to check",
    "minutes": "Unusual minutes",
    "date": "Unusual dates",
    "text": "Text read as minutes",
    "total": "Totals in the sheet that do not match its entries",
    "team": "Teams to check",
}
SIMILAR = 0.85


def row_number(row: HourRow) -> int:
    return int(re.sub(r"\D", "", row.cell))


def header_cell(row: HourRow) -> str:
    return re.sub(r"\d", "", row.cell) + "2"


def similar(a: str, b: str) -> bool:
    return difflib.SequenceMatcher(None, *sorted((a, b))).ratio() >= SIMILAR


def check_names(parsed: ParsedLogs, other_names: set[str], volunteers: list[str]) -> list[Problem]:
    """other_names: people whose hours come only from workbooks not in this sync.
    volunteers: names from the portal's volunteer info; if there are none, that check is skipped."""
    issues = []
    columns: dict[str, dict] = defaultdict(dict)  # name -> its columns
    days = defaultdict(set)
    for row in parsed.rows:
        columns[row.name].setdefault((row.source, row.tab, header_cell(row)), row)
        days[row.name].add((row.source, row.tab, row.date))
    registered = {name_key(n): n for n in volunteers}

    def report(name: str, message: str) -> None:
        issues.extend(Problem(*place, message, "name") for place in columns[name])

    for name in sorted(columns):
        if registered and name_key(name) not in registered:
            close = [n for key, n in registered.items() if similar(key, name_key(name))]
            report(name, f"{name} is spelled {' or '.join(close)} in the volunteer info" if close
                   else f"{name} is not in the volunteer info")
            if close:
                continue
        for other in sorted(set(columns) | other_names):
            if other == name or (other in columns and other < name) or not similar(name_key(name), name_key(other)):
                continue
            both_registered = name_key(name) in registered and name_key(other) in registered
            if both_registered or days[name] & days[other]:
                continue  # logged side by side in one class, so two people
            where = next((f" ({tab})" for _, tab, _ in columns.get(other, ())), "")
            report(name, f"{name} and {other}{where} may be the same person")
    return issues


def check_minutes(rows: list[HourRow]) -> list[Problem]:
    issues = []
    for row in rows:
        if row.minutes < 10:
            hint = "very short; was 60 meant?" if row.minutes == 6 else "very short"
        elif row.minutes > 90:
            hint = "longer than usual"
        elif row.minutes % 5:
            hint = "not a round number"
        else:
            continue
        issues.append(Problem(row.source, row.tab, row.cell, f"{row.minutes:g} minutes for {row.name} is {hint}", "minutes", row.date))
    return issues


def check_dates(rows: list[HourRow]) -> list[Problem]:
    """rows: one tab, in sheet order."""
    issues = []
    lines = {row_number(row): row for row in rows}
    weekdays = Counter(date.fromisoformat(day).strftime("%A") for day in {row.date for row in rows})
    usual, count = weekdays.most_common(1)[0]
    regular = weekdays.total() >= 5 and count >= weekdays.total() * 0.8
    previous = ""
    for line, row in sorted(lines.items()):
        weekday = date.fromisoformat(row.date).strftime("%A")
        if row.date < previous:
            message = f"{row.date} is earlier than {previous} above it; one of them may be mistyped"
        elif regular and weekday != usual:
            message = f"{row.date} is a {weekday}, but this class is usually on {usual}"
        else:
            message = ""
        if message:
            issues.append(Problem(row.source, row.tab, f"A{line}", message, "date", row.date))
        previous = row.date

    by_day = defaultdict(lambda: defaultdict(set))
    for row in rows:
        by_day[row.date][row.name].add(row_number(row))
    for day, people in by_day.items():
        twice = {name: found for name, found in people.items() if len(found) > 1}
        if twice:
            found = sorted(set().union(*twice.values()))
            issues.append(Problem(rows[0].source, rows[0].tab, f"A{found[-1]}",
                                  f"{day} is on rows {' and '.join(map(str, found))}, so these are counted more than once: "
                                  + ", ".join(sorted(twice)), "double", day))
    return issues


def find_issues(parsed: ParsedLogs, other_names: set[str] = frozenset(), volunteers: list[str] = ()) -> list[Problem]:
    issues = [p for p in (*parsed.problems, *parsed.warnings, *parsed.interpreted) if p.kind]
    issues += check_names(parsed, set(other_names), volunteers) + check_minutes(parsed.rows)
    tabs = defaultdict(list)
    for row in parsed.rows:
        tabs[row.source, row.tab].append(row)
    for rows in tabs.values():
        issues += check_dates(rows)
    order = list(KINDS)
    return sorted(issues, key=lambda p: (order.index(p.kind), p.source, p.tab, int(re.sub(r"\D", "", p.cell) or 0), p.cell, p.message))
