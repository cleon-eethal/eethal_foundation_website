"""Compare parsed spreadsheets with the database and work out what to change."""

import json
import uuid
from dataclasses import dataclass, field

from .checks import find_issues
from .parser import HourRow, ParsedLogs, Problem

STATE_QUERIES = {
    "people": "SELECT id, name, name_key FROM people",
    "teams": "SELECT id, organization, name AS team, activity FROM team_list ORDER BY organization, name",
    "hours": "SELECT row_key, source, tab, cell, person_id, team_id, service_date, minutes FROM hours",
    "issues": "SELECT source, tab, cell, kind, message, team_id, service_date FROM issues ORDER BY id",
    "volunteers": "SELECT name FROM volunteers ORDER BY name_key",  # names only, never emails
}


@dataclass
class Plan:
    added: list[HourRow] = field(default_factory=list)
    changed: list[tuple[HourRow, str]] = field(default_factory=list)
    removed: list[dict] = field(default_factory=list)
    unchanged: int = 0
    new_people: list[str] = field(default_factory=list)
    issues: list[Problem] = field(default_factory=list)
    large_removals: list[str] = field(default_factory=list)
    statements: list[str] = field(default_factory=list)

    @property
    def has_changes(self) -> bool:
        return bool(self.statements)


def literal(value) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, (int, float)):
        return repr(value)
    if "\0" in value:
        raise ValueError("Text contains a NUL character")
    return "'" + value.replace("'", "''") + "'"


def insert(table: str, **values) -> str:
    return f"INSERT INTO {table} ({', '.join(values)}) VALUES ({', '.join(map(literal, values.values()))});"


def update(table: str, key: str, key_value: str, **values) -> str:
    pairs = ", ".join(f"{column} = {literal(value)}" for column, value in values.items())
    return f"UPDATE {table} SET {pairs} WHERE {key} = {literal(key_value)};"


def new_id() -> str:
    return uuid.uuid4().hex


def build_plan(parsed: ParsedLogs, state: dict[str, list[dict]], now: str) -> Plan:
    plan = Plan()
    setup: list[str] = []
    changes: list[str] = []
    people = {p["name_key"]: p["id"] for p in state["people"]}
    names = {p["id"]: p["name"] for p in state["people"]}
    hours = {h["row_key"]: h for h in state["hours"]}

    def person_id(row: HourRow) -> str:
        if row.name_key not in people:
            person = people[row.name_key] = new_id()
            names[person] = row.name
            plan.new_people.append(row.name)
            setup.append(insert("people", id=person, name=row.name, name_key=row.name_key))
        return people[row.name_key]

    for row in parsed.rows:
        values = dict(source=row.source, tab=row.tab, cell=row.cell, person_id=person_id(row),
                      team_id=row.team_id, service_date=row.date, minutes=row.minutes)
        old = hours.get(row.row_key)
        if old is None:
            plan.added.append(row)
            changes.append(insert("hours", row_key=row.row_key, **values))
            continue
        differs = {k: v for k, v in values.items() if old[k] != v}
        if differs:
            changes.append(update("hours", "row_key", row.row_key, **differs))
        notes = []
        if "minutes" in differs:
            notes.append(f"{old['minutes']:g} -> {row.minutes:g} minutes")
        if "team_id" in differs:
            notes.append("now in another team" if row.team_id else "no longer in a valid team")
        if notes:
            plan.changed.append((row, ", ".join(notes)))
        else:
            plan.unchanged += 1  # at most the cell position or tab spelling moved

    present = {row.row_key for row in parsed.rows}
    for source in parsed.sources:
        stored = [h for h in hours.values() if h["source"] == source]
        gone = [h for h in stored if h["row_key"] not in present]
        if len(gone) > max(5, len(stored) * 0.1):
            plan.large_removals.append(f"{source}: {len(gone)} of {len(stored)} entries are missing")
        for old in gone:
            plan.removed.append({**old, "name": names[old["person_id"]]})
            changes.append(f"DELETE FROM hours WHERE row_key = {literal(old['row_key'])};")
    if plan.removed or plan.changed:
        # For example, a misspelled name that has been fixed in the spreadsheet.
        changes.append("DELETE FROM people WHERE id NOT IN (SELECT person_id FROM hours);")

    other_names = {names[h["person_id"]] for h in hours.values() if h["source"] not in parsed.sources}
    plan.issues = find_issues(parsed, other_names, [v["name"] for v in state["volunteers"]])
    tab_teams = {(row.source, row.tab): row.team_id for row in parsed.rows}
    issues = [dict(source=p.source, tab=p.tab, cell=p.cell, kind=p.kind, message=p.message,
                   team_id=tab_teams.get((p.source, p.tab)), service_date=p.date) for p in plan.issues]
    if issues != [i for i in state["issues"] if i["source"] in parsed.sources]:
        setup.insert(0, f"DELETE FROM issues WHERE source IN ({', '.join(map(literal, parsed.sources))});")
        changes += [insert("issues", **issue) for issue in issues]

    if setup or changes:
        run = insert("sync_runs", created_at=now, sources=json.dumps(parsed.sources), added=len(plan.added),
                     changed=len(plan.changed), removed=len(plan.removed), problems=len(parsed.problems))
        plan.statements = [run, *setup, *changes]
    return plan
