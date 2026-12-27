"""Read volunteer log workbooks. Adapted from volunteer_logs_report/src/parser.py.

Tab layout: row 1 totals, row 2 student names from column B, row 3 onwards a
date in column A and minutes under each student.

Unlike the original, nothing is dropped quietly: every cell that looks like data
but cannot be used becomes a Problem, and an unreadable workbook raises
WorkbookError rather than looking like a workbook with no hours.
"""

import math
import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from pathlib import Path

import openpyxl
from openpyxl.utils import get_column_letter

# Column headers that are not students. Matched as whole words so names are safe.
METADATA = re.compile(r"\b(notes?|teachers?|class\s*time|count|activity|total)\b", re.IGNORECASE)
DURATION = re.compile(
    r"(?:(\d+(?:\.\d+)?) ?(?:hours?|hrs?|h)\.?)?(?: ?(?:,|and|&)? ?(\d+(?:\.\d+)?) ?(?:minutes?|mins?|m)\.?)?", re.IGNORECASE)
WRITTEN_DATE = re.compile(r"([a-z]{3,9})\.? ?(\d{1,2})[ :.]*(?:, ?|(?<= ))['’]?(\d{4}|\d{2})", re.IGNORECASE)
US_DATE = re.compile(r"(\d{1,2}) ?([/-]) ?(\d{1,2}) ?\2 ?(\d{4}|\d{2})")  # month first
MONTHS = "january february march april may june july august september october november december".split()
EARLIEST_YEAR = 2010


class WorkbookError(Exception):
    """The input cannot be trusted, so nothing should be synced."""


@dataclass(frozen=True)
class Problem:
    source: str
    tab: str
    cell: str
    message: str
    kind: str = ""  # one of checks.KINDS, or "" if nobody needs to fix it
    date: str | None = None

    @property
    def where(self) -> str:
        return " / ".join(part for part in (self.source, f"{self.tab} {self.cell}".strip()) if part)


@dataclass(frozen=True)
class HourRow:
    row_key: str
    source: str
    tab: str
    cell: str
    name: str
    name_key: str
    team_id: str | None  # None if the tab is not a valid team
    date: str
    minutes: float


@dataclass(frozen=True)
class TeamInfo:
    id: str
    organization: str
    team: str
    activity: str


@dataclass
class ParsedLogs:
    rows: list[HourRow] = field(default_factory=list)
    problems: list[Problem] = field(default_factory=list)
    warnings: list[Problem] = field(default_factory=list)
    # Words typed where minutes go, such as "Absent" or "No class".
    comments: list[Problem] = field(default_factory=list)
    # Text with units that was turned into minutes.
    interpreted: list[Problem] = field(default_factory=list)
    sources: list[str] = field(default_factory=list)
    ignored_files: list[str] = field(default_factory=list)


def clean(value) -> str:
    return re.sub(r"\s+", " ", str(value)).strip()


def name_key(name: str) -> str:
    return clean(name).casefold()


def org_key(name: str) -> str:
    return clean(name).upper()


def team_key(name: str) -> str:
    return re.sub(r"[\s\-]+", "", name.upper())


def source_id(path: Path) -> str:
    """Workbook identity, stable across downloads: 'LATS log (1).xlsx' == 'LATS log.xlsx'."""
    return org_key(re.sub(r"\s*\(\d+\)$", "", path.stem))


def organization_from_filename(path: Path) -> str:
    source = source_id(path)
    match = re.match(r"(.+?)\s+VOLUNTEER\s+LOG", source)
    name = match.group(1) if match else source
    return clean(re.sub(r"\s*-?\s*\b20\d{2}\b\s*-?\s*", " ", name))


def _open(path: Path, **options):
    try:
        return openpyxl.load_workbook(path, **options)
    except Exception as error:
        raise WorkbookError(f"Could not open {path.name}: {error}") from error


def match_team(tab: str, organization: str, teams: list[TeamInfo]) -> tuple[TeamInfo | None, str | None]:
    """Find a tab's team on the portal's list, preferring the workbook's own organization.

    Returns the team and a note if there is something to say. Names must match,
    apart from capitals, spaces and hyphens: a guess could credit the wrong team.
    """
    named = [t for t in teams if team_key(t.team) == team_key(tab)]
    own = [t for t in named if org_key(t.organization) == org_key(organization)]
    if own:
        return own[0], None
    if len(named) == 1:
        return named[0], f"matched to team '{named[0].team}' in '{named[0].organization}'"
    if named:
        return None, f"'{tab}' is a team in {', '.join(t.organization for t in named)}, but '{organization}' in the file name is none of them"
    return None, f"'{tab}' is not a team in the portal"


def read_date(value) -> date | None:
    """A spreadsheet date, or text such as "July 19, '26" or "7/19/2026", with the month first as in the US. Text needs a year."""
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, (int, float)) and not isinstance(value, bool) and 0 < value < 100_000:
        return date(1899, 12, 30) + timedelta(days=int(value))
    if isinstance(value, str):
        if match := WRITTEN_DATE.fullmatch(clean(value)):
            name, day, year = match.groups()
            month = next((n for n, full in enumerate(MONTHS, start=1) if full.startswith(name.lower())), 0)
        elif match := US_DATE.fullmatch(clean(value)):
            month, _, day, year = match.groups()
        else:
            return None
        try:
            return date(int(year) + (2000 if len(year) == 2 else 0), int(month), int(day))
        except ValueError:  # such as February 30, or an unknown month
            return None
    return None


def read_minutes(value) -> float | None:
    """Minutes from a number, or from text with clear units such as '30 mins' or '1 hr 15 min'.

    The whole cell must fit. '30 mins late' could mean arriving late and '1:30'
    could be a time of day, so those are reported instead of guessed.
    """
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        return None
    if isinstance(value, str) and (match := DURATION.fullmatch(clean(value))) and any(match.groups()):
        hours, minutes = match.groups()
        return float(hours or 0) * 60 + float(minutes or 0)
    try:
        minutes = float(value)
    except ValueError:
        return None
    return minutes if math.isfinite(minutes) and minutes >= 0 else None


def has_units(value) -> bool:
    return isinstance(value, str) and bool(re.search("[a-z]", value, re.IGNORECASE)) and read_minutes(value) is not None


def is_comment(value) -> bool:
    """Text that does not start with a number, so '30 mins' is not a comment."""
    return isinstance(value, str) and read_minutes(value) is None and not value.strip()[:1].isdigit()


def is_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def is_blank(value) -> bool:
    return value is None or (isinstance(value, str) and not value.strip())


def _parse_tab(sheet, formulas, source, organization, teams, years, today, out: ParsedLogs) -> bool:
    """Read one tab. Dates outside years, if any are given, are not counted. Returns whether it has the volunteer log layout."""
    tab = clean(sheet.title)
    grid = [list(row) for row in sheet.iter_rows(values_only=True)]
    if len(grid) < 3:
        out.warnings.append(Problem(source, tab, "", "tab has no data rows, skipped"))
        return len(grid) == 2 and any(not is_blank(v) for v in grid[1][1:])

    students: list[tuple[int, str]] = []
    unnamed: list[int] = []
    in_metadata = False
    for column in range(1, len(grid[1])):
        header = grid[1][column]
        letter = get_column_letter(column + 1)
        has_minutes = any(read_minutes(row[column]) for row in grid[2:])
        if is_blank(header):
            if has_minutes and not in_metadata:
                unnamed.append(column)
        elif METADATA.search(clean(header)):
            in_metadata = True
        elif in_metadata:
            if has_minutes:
                out.problems.append(Problem(source, tab, f"{letter}2", f"column '{clean(header)}' is after the notes columns, so its numbers were not read", "not_counted"))
        elif name_key(header).rstrip(":") != "date":
            students.append((column, clean(header).title()))
    if not students and not unnamed:
        out.warnings.append(Problem(source, tab, "", "no student names in row 2, skipped"))
        return False
    for column in unnamed:
        out.problems.append(Problem(source, tab, f"{get_column_letter(column + 1)}2", "numbers in a column with no student name", "not_counted"))
    for name, count in Counter(name for _, name in students).items():
        if count > 1:
            out.warnings.append(Problem(source, tab, "", f"'{name}' has {count} columns; all of them are counted", "double"))

    for column, name in students:
        # Row 1 normally adds up the column in hours. Text cells are left out, as SUM does.
        shown, *cells = (row[column] for row in (grid[0], *grid[2:]))
        minutes = sum(v for v in cells if is_number(v))
        if is_number(shown) and min(abs(shown - minutes / 60), abs(shown - minutes)) > 0.02:
            out.warnings.append(Problem(source, tab, f"{get_column_letter(column + 1)}1",
                                        f"total for {name} shows {shown:.2f} hours, but the entries add up to {minutes / 60:.2f}", "total"))

    team, note = match_team(tab, organization, teams)
    before = len(out.rows)
    seen: Counter = Counter()
    wrong_year: dict[int, list[tuple[int, int]]] = defaultdict(list)  # year -> (row, entries)
    for index, row in enumerate(grid[2:], start=3):
        filled = []
        for column, name in students:
            cell = f"{get_column_letter(column + 1)}{index}"
            value = row[column]
            if is_blank(value):
                formula = formulas[cell].value
                if isinstance(formula, str) and formula.startswith("="):
                    out.problems.append(Problem(source, tab, cell, f"formula for {name} has no saved result; re-download the file", "not_counted"))
                continue
            if is_comment(value):
                out.comments.append(Problem(source, tab, cell, clean(value)))
            elif read_minutes(value) != 0:
                filled.append((name, cell, value))
        if not filled:
            continue
        day = read_date(row[0])
        if day is None or not EARLIEST_YEAR <= day.year <= today.year + 1:
            shown = "missing" if is_blank(row[0]) else f"not usable ({day or repr(row[0])})"
            out.problems.append(Problem(source, tab, f"A{index}", f"date is {shown}, so {len(filled)} entries on this row were skipped", "not_counted"))
            continue
        if years and day.year not in years:
            wrong_year[day.year].append((index, len(filled)))
            continue
        if day > today:
            out.warnings.append(Problem(source, tab, f"A{index}", f"date {day} is in the future", "date", day.isoformat()))

        for name, cell, value in filled:
            base = "|".join((source, team_key(tab), name_key(name), day.isoformat()))
            seen[base] += 1
            key = f"{base}|{seen[base]}"
            minutes = read_minutes(value)
            if minutes is None:
                out.problems.append(Problem(source, tab, cell, f"{value!r} for {name} is not a number of minutes", "not_counted", day.isoformat()))
                continue
            if has_units(value):
                out.interpreted.append(Problem(source, tab, cell, f"{clean(value)!r} for {name} read as {minutes:g} minutes; the total in the sheet leaves it out", "text", day.isoformat()))
            out.rows.append(HourRow(
                key, source, tab, cell, name, name_key(name), team and team.id, day.isoformat(), minutes))
    for year, found in sorted(wrong_year.items()):
        rows = [row for row, _ in found]
        where = f"row {rows[0]} has a {year} date" if len(rows) == 1 else f"{len(rows)} rows from {rows[0]} to {rows[-1]} have {year} dates"
        out.problems.append(Problem(source, tab, f"A{rows[0]}", f"{where}, but this log is for {' and '.join(map(str, sorted(years)))}, "
                                    f"so {sum(n for _, n in found)} entries were skipped", "not_counted"))
    if note and len(out.rows) > before:
        out.warnings.append(Problem(source, tab, "", note, "" if team else "team"))
    return bool(students)


def parse_workbook(path: Path, name: Path, years: set[int], teams: list[TeamInfo], today: date, out: ParsedLogs) -> None:
    """name: what the workbook is called, if that differs from the file."""
    source = source_id(name)
    values, formulas = _open(path, data_only=True), _open(path)
    before = len(out.rows)
    tabs = Counter(team_key(clean(s.title)) for s in values.worksheets)
    if clash := [t for t, n in tabs.items() if n > 1]:
        raise WorkbookError(f"{name.name} has tabs whose names differ only by spaces or hyphens: {', '.join(clash)}")
    recognized = [_parse_tab(sheet, formulas[sheet.title], source, organization_from_filename(name), teams, years, today, out)
                  for sheet in values.worksheets]
    if not any(recognized):
        raise WorkbookError(f"{name.name} does not look like a volunteer log")
    if len(out.rows) == before:
        out.warnings.append(Problem(source, "", "", "no hours have been entered in this workbook"))
    out.sources.append(source)


def _read_all(logs: list[tuple[Path, Path, set[int]]], teams, today, out: ParsedLogs) -> ParsedLogs:
    """logs: (file, name, years) for each workbook."""
    if not logs:
        raise WorkbookError("No volunteer logs found")
    repeated = [s for s, n in Counter(source_id(name) for _, name, _ in logs).items() if n > 1]
    if repeated:
        raise WorkbookError(f"More than one copy of: {', '.join(repeated)}. Keep only the latest, or give them different names.")
    for path, name, years in logs:
        parse_workbook(path, name, years, teams, today or date.today(), out)
    return out


def parse_logs(folder: Path, logs: list, teams: list[TeamInfo], today: date | None = None) -> ParsedLogs:
    """Read the logs that google.download_logs() saved."""
    return _read_all([(folder / f"{log.google_id}.xlsx", Path(f"{log.name}.xlsx"), {log.year}) for log in logs if log.status == "read"],
                     teams, today, ParsedLogs())


def parse_folder(folder: Path, teams: list[TeamInfo], today: date | None = None) -> ParsedLogs:
    """Read workbooks downloaded by hand. A year in the file name says which dates to expect."""
    out = ParsedLogs()
    logs = []
    for path in sorted(p for p in folder.iterdir() if p.suffix.lower() in (".xlsx", ".xls") and not p.name.startswith("~")):
        if re.search("teams info|master list", path.name, re.IGNORECASE):  # now managed in the portal
            out.ignored_files.append(path.name)
        elif path.suffix.lower() == ".xls":
            raise WorkbookError(f"{path.name} is the old .xls format; save it as .xlsx")
        else:
            logs.append((path, path, set(map(int, re.findall(r"20\d{2}", path.stem)))))
    return _read_all(logs, teams, today, out)
