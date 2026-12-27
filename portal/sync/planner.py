"""Compare parsed spreadsheets with the database and work out what to change."""

import difflib
import json
import uuid
from dataclasses import dataclass, field

from .parser import HourRow, ParsedLogs, clean

STATE_QUERIES = {
    "people": "SELECT id, name FROM people",
    "aliases": "SELECT name_key, team_id, person_id FROM person_aliases",
    "teams": "SELECT id, organization, name, activity, org_key, team_key FROM teams",
    "hours": "SELECT row_key, source, tab, cell, source_name, person_id, team_id, service_date, minutes, removed_at FROM imported_hours",
    "corrections": "SELECT row_key, minutes FROM hour_corrections",
}


@dataclass
class Plan:
    added: list[HourRow] = field(default_factory=list)
    changed: list[tuple[HourRow, str]] = field(default_factory=list)
    removed: list[dict] = field(default_factory=list)
    unchanged: int = 0
    kept: int = 0  # already stored, but this time the cell could not be read
    new_people: list[str] = field(default_factory=list)
    similar_names: list[tuple[str, str]] = field(default_factory=list)
    corrected: list[str] = field(default_factory=list)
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
    run = new_id()
    setup: list[str] = []
    changes: list[str] = []

    teams = {(t["org_key"], t["team_key"]): t for t in state["teams"]}
    aliases = {(a["name_key"], a["team_id"]): a["person_id"] for a in state["aliases"]}
    names = {p["id"]: p["name"] for p in state["people"]}
    known_names = sorted(set(names.values()))
    hours = {h["row_key"]: h for h in state["hours"]}
    corrected = {c["row_key"] for c in state["corrections"]}

    def team_id(row: HourRow) -> str:
        key = (row.org_key, row.team_key)
        team = teams.get(key)
        if team is None:
            team = teams[key] = dict(id=new_id(), organization=row.organization, name=row.team,
                                     activity=row.activity, org_key=row.org_key, team_key=row.team_key)
            setup.append(insert("teams", **team))
        elif row.activity != team["activity"] and row.activity != "Unknown":
            team["activity"] = row.activity
            setup.append(update("teams", "id", team["id"], activity=row.activity))
        return team["id"]

    def person_id(row: HourRow, team: str) -> str:
        found = aliases.get((row.name_key, team)) or aliases.get((row.name_key, None))
        if found:
            return found
        person = aliases[(row.name_key, None)] = new_id()
        names[person] = row.name
        plan.new_people.append(row.name)
        setup.append(insert("people", id=person, name=row.name))
        setup.append(insert("person_aliases", name_key=row.name_key, team_id=None, person_id=person))
        return person

    for row in parsed.rows:
        team = team_id(row)
        person = person_id(row, team)
        values = dict(source=row.source, tab=row.tab, cell=row.cell, source_name=row.name, person_id=person,
                      team_id=team, service_date=row.date, minutes=row.minutes, removed_at=None)
        old = hours.get(row.row_key)
        if old is None:
            plan.added.append(row)
            changes.append(insert("imported_hours", row_key=row.row_key, **values, last_run_id=run))
            continue
        differs = {k: v for k, v in values.items() if old[k] != v}
        if not differs:
            plan.unchanged += 1
            continue
        changes.append(update("imported_hours", "row_key", row.row_key, **differs, last_run_id=run))
        notes = []
        if "minutes" in differs:
            notes.append(f"{old['minutes']:g} -> {row.minutes:g} minutes")
        if "removed_at" in differs:
            notes.append("is back in the spreadsheet")
        if "person_id" in differs:
            notes.append(f"now counted for {names[person]}")
        if "team_id" in differs:
            notes.append(f"now in team {row.organization}/{row.team}")
        if notes:
            plan.changed.append((row, ", ".join(notes)))
        else:
            plan.unchanged += 1  # only the cell position or tab spelling moved
        if row.row_key in corrected and ("minutes" in differs or "removed_at" in differs):
            plan.corrected.append(f"{row.name}, {row.date}: spreadsheet row changed")

    present = {row.row_key for row in parsed.rows}
    unreadable = {p.row_key for p in parsed.problems if p.row_key}
    for source in parsed.sources:
        active = [h for h in hours.values() if h["source"] == source and h["removed_at"] is None]
        gone = [h for h in active if h["row_key"] not in present]
        plan.kept += sum(h["row_key"] in unreadable for h in gone)
        gone = [h for h in gone if h["row_key"] not in unreadable]
        if len(gone) > max(5, len(active) * 0.1):
            plan.large_removals.append(f"{source}: {len(gone)} of {len(active)} entries are missing")
        for old in gone:
            plan.removed.append(old)
            changes.append(update("imported_hours", "row_key", old["row_key"], removed_at=now, last_run_id=run))
            if old["row_key"] in corrected:
                plan.corrected.append(f"{old['source_name']}, {old['service_date']}: spreadsheet row removed")

    pool = known_names + plan.new_people
    for name in plan.new_people:
        for match in difflib.get_close_matches(name, [n for n in pool if n != name], n=2, cutoff=0.85):
            pair = tuple(sorted((clean(name), clean(match))))
            if pair not in plan.similar_names:
                plan.similar_names.append(pair)

    if setup or changes:
        plan.statements = [
            insert("import_runs", id=run, created_at=now, sources=json.dumps(parsed.sources),
                   added=len(plan.added), changed=len(plan.changed), removed=len(plan.removed),
                   problems=len(parsed.problems)),
            *setup, *changes]
    return plan
