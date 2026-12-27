#!/usr/bin/env python3
"""Copy volunteer hours from downloaded spreadsheets into the portal database.

Shows a preview and changes nothing unless --apply is given:

    venv/bin/python portal/sync_to_db.py --input-dir ~/volunteer-logs/2026
    venv/bin/python portal/sync_to_db.py --input-dir ~/volunteer-logs/2026 --apply
"""

import argparse
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from sync.database import DatabaseError, WranglerDatabase
from sync.parser import ParsedLogs, WorkbookError, parse_folder
from sync.planner import STATE_QUERIES, Plan, build_plan


def section(title: str, lines: list[str], limit: int | None) -> None:
    if not lines:
        return
    print(f"\n{title} ({len(lines)})")
    for line in lines[:limit]:
        print(f"  - {line}")
    if limit is not None and len(lines) > limit:
        print(f"  ... and {len(lines) - limit} more (use --verbose to see all)")


def show(parsed: ParsedLogs, plan: Plan, verbose: bool) -> None:
    limit = None if verbose else 15
    print(f"Read {len(parsed.sources)} workbooks: {len(parsed.rows)} entries, "
          f"{sum(r.minutes for r in parsed.rows) / 60:,.2f} hours")
    section("Files not read as volunteer logs", parsed.ignored_files, limit)
    # Problems mean missing hours, so they are never shortened.
    section("SKIPPED: fix these in the spreadsheet", [f"{p.where}: {p.message}" for p in parsed.problems], None)
    section("Please check", [f"{p.where}: {p.message}" for p in parsed.warnings], limit)
    section("Text read as minutes, please check", [f"{p.where}: {p.message}" for p in parsed.interpreted], limit)
    comments = Counter(p.message.lower() for p in parsed.comments)
    section("Text read as comments, not hours", [f"{text!r} x{n}" for text, n in comments.most_common()], limit)
    section("New people", sorted(plan.new_people), limit)
    section("Possibly the same person", [f"{a} / {b}" for a, b in plan.similar_names], limit)
    added = Counter((r.source, r.tab) for r in plan.added)
    section("New hours by tab", [f"{s} / {t}: {n} entries" for (s, t), n in added.items()], limit)
    section("Changed", [f"{r.name}, {r.date}: {note}" for r, note in plan.changed], limit)
    section("Removed from the spreadsheet",
            [f"{h['source_name']}, {h['service_date']}, {h['minutes']:g} minutes ({h['source']} / {h['tab']})" for h in plan.removed], limit)
    section("Corrected in the portal, please review (the correction still counts)", plan.corrected, limit)
    print(f"\nSummary: {len(plan.added)} new, {len(plan.changed)} changed, {len(plan.removed)} removed, "
          f"{plan.unchanged} unchanged, {len(parsed.problems)} problems")
    if plan.kept:
        print(f"{plan.kept} stored entries were left as they were because their cell can no longer be read.")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--input-dir", type=Path, required=True, help="folder of volunteer log .xlsx files")
    parser.add_argument("--teams-info", type=Path, help="Teams Info workbook (default: the one in the folder)")
    parser.add_argument("--target", choices=("local", "remote"), default="local", help="database to use (default: local)")
    parser.add_argument("--persist-to", type=Path, help="folder for the local database (used by tests)")
    parser.add_argument("--apply", action="store_true", help="save the changes after showing them")
    parser.add_argument("--yes", action="store_true", help="with --apply, do not ask for confirmation")
    parser.add_argument("--allow-removals", action="store_true", help="accept an unusually large number of removed entries")
    parser.add_argument("--verbose", action="store_true", help="show every line")
    args = parser.parse_args(argv)

    try:
        if not args.input_dir.is_dir():
            raise WorkbookError(f"Folder not found: {args.input_dir}")
        database = WranglerDatabase(args.target, args.persist_to)
        parsed = parse_folder(args.input_dir, args.teams_info)
        now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
        plan = build_plan(parsed, database.read(STATE_QUERIES), now)
        show(parsed, plan, args.verbose)

        if plan.large_removals and not args.allow_removals:
            print("\nSTOPPED: too many entries disappeared. Is a file incomplete, or a tab renamed?")
            for line in plan.large_removals:
                print(f"  - {line}")
            print("If this is right, run again with --allow-removals.")
            return 2
        if not plan.has_changes:
            print("The database is already up to date.")
            return 0
        if not args.apply:
            print("Preview only: nothing was saved. Add --apply to save.")
            return 0
        if not args.yes and input(f"Save to the {args.target} database? [y/N] ").strip().lower() != "y":
            print("Nothing was saved.")
            return 1
        database.write(plan.statements)
        if build_plan(parsed, database.read(STATE_QUERIES), now).has_changes:
            raise DatabaseError("The saved data does not match the spreadsheets; run the preview again")
        print("Saved, and checked against the spreadsheets.")
        return 0
    except (WorkbookError, DatabaseError) as error:
        print(f"\nERROR: {error}\nThe sync stopped.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
