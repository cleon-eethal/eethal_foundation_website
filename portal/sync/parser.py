"""Read volunteer log workbooks. Adapted from volunteer_logs_report/src/parser.py.

Tab layout: row 1 totals, row 2 student names from column B, row 3 onwards a
date in column A and minutes under each student.

Unlike the original, nothing is dropped quietly: every cell that looks like data
but cannot be used becomes a Problem, and an unreadable workbook raises
WorkbookError rather than looking like a workbook with no hours.
"""

import math
import re
from collections import Counter
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from pathlib import Path

import openpyxl
from openpyxl.utils import get_column_letter

# Column headers that are not students. Matched as whole words so names are safe.
METADATA = re.compile(r"\b(notes?|teachers?|class\s*time|count|activity|total)\b", re.IGNORECASE)
DURATION = re.compile(
    r"(?:(\d+(?:\.\d+)?) ?(?:hours?|hrs?|h)\.?)?(?: ?(?:,|and|&)? ?(\d+(?:\.\d+)?) ?(?:minutes?|mins?|m)\.?)?", re.IGNORECASE)
EARLIEST_YEAR = 2010


class WorkbookError(Exception):
    """The input cannot be trusted, so nothing should be synced."""


@dataclass(frozen=True)
class Problem:
    where: str
    message: str
    # Set when the cell belongs to a known student and date. An hour already in
    # the database under this key is kept instead of being treated as deleted.
    row_key: str | None = None


@dataclass(frozen=True)
class HourRow:
    row_key: str
    source: str
    tab: str
    cell: str
    name: str
    name_key: str
    organization: str
    org_key: str
    team: str
    team_key: str
    activity: str
    date: str
    minutes: float


@dataclass(frozen=True)
class TeamInfo:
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


def _team_words(name: str) -> list[str]:
    return re.findall(r"[^\W\d_]+|\d+", name.upper())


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


def load_teams_info(path: Path) -> list[TeamInfo]:
    book = _open(path, data_only=True)
    rows = book.worksheets[0].iter_rows(values_only=True)
    header = [clean(v) if v is not None else "" for v in next(rows, ())]
    wanted = ("Organization Name", "Team", "Activity")
    if missing := [column for column in wanted if column not in header]:
        raise WorkbookError(f"{path.name} is missing columns: {', '.join(missing)}")
    columns = [header.index(column) for column in wanted]
    teams: dict[tuple[str, str], TeamInfo] = {}
    for row in rows:
        org, team, activity = (clean(row[i]) if row[i] is not None else "" for i in columns)
        if org and team:
            teams.setdefault((org_key(org), team_key(team)), TeamInfo(org, team, activity or "Unknown"))
    if not teams:
        raise WorkbookError(f"{path.name} lists no teams")
    return list(teams.values())


def match_team(tab: str, organization: str, teams: list[TeamInfo]) -> tuple[TeamInfo, str | None]:
    """Find a tab's team, preferring the workbook's own organization.

    Returns the team and a warning if the match was not exact. Ambiguous matches
    are reported as Unknown rather than guessed.
    """
    own = [t for t in teams if org_key(t.organization) == org_key(organization)]
    words = _team_words(tab)

    def exact(candidates):
        return [t for t in candidates if team_key(t.team) == team_key(tab)]

    def partial(candidates):
        # Whole words only, so "Team 1" does not match "Team 10".
        def contains(big, small):
            return bool(small) and any(big[i:i + len(small)] == small for i in range(len(big) - len(small) + 1))
        return [t for t in candidates
                if contains(words, _team_words(t.team)) or contains(_team_words(t.team), words)]

    for candidates, matcher in ((own, exact), (own, partial), (teams, exact), (teams, partial)):
        found = matcher(candidates)
        if len(found) == 1:
            team = found[0]
            if candidates is own and matcher is exact:
                return team, None
            return team, f"matched to team '{team.team}' in '{team.organization}'; please check"
        if found:
            options = ", ".join(f"{t.organization}/{t.team}" for t in found)
            return TeamInfo(organization, tab, "Unknown"), f"could be any of {options}; left as Unknown"
    return TeamInfo(organization, tab, "Unknown"), "not in Teams Info; activity left as Unknown"


def read_date(value) -> date | None:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, (int, float)) and not isinstance(value, bool) and 0 < value < 100_000:
        return date(1899, 12, 30) + timedelta(days=int(value))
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


def is_blank(value) -> bool:
    return value is None or (isinstance(value, str) and not value.strip())


def _parse_tab(sheet, formulas, source, organization, teams, today, out: ParsedLogs) -> bool:
    """Read one tab. Returns whether it has the volunteer log layout."""
    tab = clean(sheet.title)
    where = f"{source} / {tab}"
    grid = [list(row) for row in sheet.iter_rows(values_only=True)]
    if len(grid) < 3:
        out.warnings.append(Problem(where, "tab has no data rows, skipped"))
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
                out.problems.append(Problem(f"{where} {letter}2", f"column '{clean(header)}' is after the notes columns, so its numbers were not read"))
        elif name_key(header).rstrip(":") != "date":
            students.append((column, clean(header).title()))
    if not students and not unnamed:
        out.warnings.append(Problem(where, "no student names in row 2, skipped"))
        return False
    for column in unnamed:
        out.problems.append(Problem(f"{where} {get_column_letter(column + 1)}2", "numbers in a column with no student name"))
    for name, count in Counter(name for _, name in students).items():
        if count > 1:
            out.warnings.append(Problem(where, f"'{name}' has {count} columns; all of them are counted"))

    team, note = match_team(tab, organization, teams)
    before = len(out.rows)
    seen: Counter = Counter()
    for index, row in enumerate(grid[2:], start=3):
        filled = []
        for column, name in students:
            cell = f"{get_column_letter(column + 1)}{index}"
            value = row[column]
            if is_blank(value):
                formula = formulas[cell].value
                if isinstance(formula, str) and formula.startswith("="):
                    out.problems.append(Problem(f"{where} {cell}", f"formula for {name} has no saved result; re-download the file"))
                continue
            if is_comment(value):
                out.comments.append(Problem(f"{where} {cell}", clean(value)))
            elif read_minutes(value) != 0:
                filled.append((name, cell, value))
        if not filled:
            continue
        day = read_date(row[0])
        if day is None or not EARLIEST_YEAR <= day.year <= today.year + 1:
            shown = "missing" if is_blank(row[0]) else f"not usable ({row[0]!r})"
            out.problems.append(Problem(f"{where} A{index}", f"date is {shown}, so {len(filled)} entries on this row were skipped"))
            continue
        if day > today:
            out.warnings.append(Problem(f"{where} A{index}", f"date {day} is in the future"))
        years = re.findall(r"20\d{2}", source)
        if years and str(day.year) not in years:
            out.warnings.append(Problem(f"{where} A{index}", f"date {day} does not match the year in the file name"))

        for name, cell, value in filled:
            base = "|".join((source, team_key(tab), name_key(name), day.isoformat()))
            seen[base] += 1
            key = f"{base}|{seen[base]}"
            minutes = read_minutes(value)
            if minutes is None:
                out.problems.append(Problem(f"{where} {cell}", f"{value!r} for {name} is not a number of minutes", key))
                continue
            if has_units(value):
                out.interpreted.append(Problem(f"{where} {cell}", f"{clean(value)!r} for {name} read as {minutes:g} minutes"))
            if minutes < 10 or minutes > 720:
                out.warnings.append(Problem(f"{where} {cell}", f"{minutes:g} minutes for {name} looks unusual"))
            out.rows.append(HourRow(
                key, source, tab, cell, name, name_key(name), team.organization, org_key(team.organization),
                team.team, team_key(team.team), team.activity, day.isoformat(), minutes))
    if note and len(out.rows) > before:
        out.warnings.append(Problem(where, note))
    return bool(students)


def parse_workbook(path: Path, teams: list[TeamInfo], today: date, out: ParsedLogs) -> None:
    source = source_id(path)
    values, formulas = _open(path, data_only=True), _open(path)
    before = len(out.rows)
    tabs = Counter(team_key(clean(s.title)) for s in values.worksheets)
    if clash := [t for t, n in tabs.items() if n > 1]:
        raise WorkbookError(f"{path.name} has tabs whose names differ only by spaces or hyphens: {', '.join(clash)}")
    recognized = [_parse_tab(sheet, formulas[sheet.title], source, organization_from_filename(path), teams, today, out)
                  for sheet in values.worksheets]
    if not any(recognized):
        raise WorkbookError(f"{path.name} does not look like a volunteer log")
    if len(out.rows) == before:
        out.warnings.append(Problem(source, "no hours have been entered in this workbook"))
    out.sources.append(source)


def parse_folder(folder: Path, teams_info: Path | None = None, today: date | None = None) -> ParsedLogs:
    today = today or date.today()
    out = ParsedLogs()
    files = sorted(p for p in folder.iterdir()
                   if p.suffix.lower() in (".xlsx", ".xls") and not p.name.startswith("~"))
    infos = [p for p in files if "teams info" in p.name.lower()]
    if teams_info is None:
        if len(infos) != 1:
            raise WorkbookError(f"Expected one Teams Info file in {folder}, found {len(infos)}; choose one with --teams-info")
        teams_info = infos[0]
    logs = []
    for path in files:
        if path in infos or path.resolve() == teams_info.resolve() or "master list" in path.name.lower():
            out.ignored_files.append(path.name)
        elif path.suffix.lower() == ".xls":
            raise WorkbookError(f"{path.name} is the old .xls format; save it as .xlsx")
        else:
            logs.append(path)
    if not logs:
        raise WorkbookError(f"No volunteer logs found in {folder}")
    repeated = [s for s, n in Counter(map(source_id, logs)).items() if n > 1]
    if repeated:
        raise WorkbookError(f"More than one copy of: {', '.join(repeated)}. Keep only the latest.")
    teams = load_teams_info(teams_info)
    for path in logs:
        parse_workbook(path, teams, today, out)
    return out
