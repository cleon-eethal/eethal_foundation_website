# Volunteer hours portal

Copies volunteer hours from the Google Sheets logs into a Cloudflare D1 database. A read-only page shows the results.

**This repository is public.** Never commit spreadsheets, database files or real names. Tests and samples use made-up people.

## Set up (once)

From the repository root:

```sh
python3 -m venv venv
venv/bin/pip install -r portal/requirements.txt
cd portal && npm install && npm run db:migrate
```

## Sync hours

1. Download the volunteer logs and the Teams Info sheet as `.xlsx` into one folder outside this repository. Keep only the latest copy of each.
2. Preview. This saves nothing:

   ```sh
   venv/bin/python portal/sync_to_db.py --input-dir ~/volunteer-logs/2026
   ```

3. Fix anything listed under **SKIPPED** in the spreadsheet, download it again, then add `--apply` to save.

Running it twice does not count hours twice. It uses the local database unless `--target remote` is given; the remote database does not exist yet.

To try it with made-up data:

```sh
venv/bin/python portal/make_sample_data.py portal/data/sample
venv/bin/python portal/sync_to_db.py --input-dir portal/data/sample --apply
```

## See the data in a browser

```sh
cd portal
npm run dev                  # the sample database
npm run dev -- real-2025     # portal/data/real-2025
```

Open <http://localhost:8787/portal/>. It needs Hugo 0.154.2. The page works only on this computer: there is no login yet, so the API refuses every request that does not come from the local dev server.

## Rules

- `effective_hours` is the view to report from. It combines spreadsheet hours, corrections and manually added hours.
- The sync only writes spreadsheet data. A correction made in the portal always counts, and is flagged if the spreadsheet row later changes.
- Hours removed from a spreadsheet stop counting but stay in the database. If more than 10% of a workbook (and more than 5 entries) disappears, the sync stops until you pass `--allow-removals`.
- Only the workbooks in the folder are compared, so syncing 2026 leaves 2025 alone.
- Renaming a workbook makes it look new and would count its hours twice. Keep file names the same.
- Text such as "Absent" or "No class" is treated as a comment. Clear units such as "30 mins" or "1 hr 15 min" are read as minutes and listed for checking. Anything unclear, such as "30 mins late" or "1:30", is reported as SKIPPED.
- Different spellings of a name become different people until they are merged.

## Tests

```sh
cd portal && npm run check && npm test
```
