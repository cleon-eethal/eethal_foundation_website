# Volunteer hours portal

Copies volunteer hours from the Google Sheets logs into a Cloudflare D1 database, shows reports from it, and lets admins manage volunteer details.

There are two kinds of data:

- **Hours come from the spreadsheets.** To fix an hour, a name in a log or a team, change the spreadsheet and sync again. Hours cannot be edited in the portal, and can be rebuilt from the spreadsheets at any time.
- **Volunteer details, organizations and teams live only in the database.** They are managed in the portal's **Manage** section. The sync checks names and teams against them, and never changes them. **Deleting the database loses these.** **Download list** backs up the volunteers, but not the list of teams.

**This repository is public.** Never commit spreadsheets, database files or real names. Tests and samples use made-up people.

## Set up (once)

From the repository root:

```sh
python3 -m venv venv
venv/bin/pip install -r portal/requirements.txt
cd portal && npm install && npm run db:migrate
```

## Sync hours

```sh
venv/bin/python portal/sync_to_db.py --from-google            # preview, saves nothing
venv/bin/python portal/sync_to_db.py --from-google --apply    # save
```

This reads the Google Drive folder of every year that is switched on under **Manage > Years**, including subfolders. Every Google Sheet with "volunteer log" in its name is synced, except copies ("Copy of ..."). Access is read-only, and the downloaded files are deleted when it finishes.

It signs in with a Google service account. Share each year's folder with that account as Viewer, and say where its key is in `~/.config/eethal/sync.json`, outside this repository. **Never put the key in this repository.**

```json
{"key_file": "/path/to/service-account-key.json"}
```

To use downloaded `.xlsx` files instead, put the latest copy of each log in one folder outside this repository and use `--input-dir FOLDER`.

Names in the logs are checked against the portal's volunteer info. A Master List or Teams Info file in the folder is skipped.

Running it twice does not count hours twice. It uses the local database unless `--target remote` is given; the remote database does not exist yet.

To try it with made-up data:

```sh
venv/bin/python portal/make_sample_data.py portal/data/sample
(cd portal && npx wrangler d1 execute eethal-portal --local --file data/sample/teams.sql)
venv/bin/python portal/sync_to_db.py --input-dir portal/data/sample --apply
```

## Manage volunteer details

Under **Manage > Volunteer info**, add or edit one volunteer, or upload an `.xlsx` or `.csv` file. The first sheet needs a `Student Name` heading; `Student's Email`, `Parent email`, `Team` and `Organization` are optional.

- An upload shows what would change before anything is saved. One unusable row stops the whole upload.
- Teams and organizations must be on the **Organizations & teams** list; any other name is an unusable row.
- Volunteers are matched by name. Blank cells keep the stored value, and people missing from the file are kept.
- To correct a name, edit the volunteer. Uploading the new spelling would add a second person.
- Download list writes the same columns, so a backup can be uploaded again.

## Manage organizations and teams

**Manage > Organizations & teams** holds the only valid organizations and teams.

- A log tab belongs to the team with the same name, ignoring capitals, spaces and hyphens. The workbook's own organization is tried first.
- Hours from a tab that matches no team are still counted, but without a team, and are listed under **To fix**.
- After renaming a team, rename its tab in the Google Sheet too.
- A team with volunteers or hours cannot be deleted, nor an organization with teams.

## See the data in a browser

```sh
cd portal
npm run dev                  # the sample database
npm run dev -- real-2025     # portal/data/real-2025
```

Open <http://localhost:8787/portal/>. It needs Hugo 0.154.2. The page works only on this computer: there is no login yet, so the API refuses every request that does not come from the local dev server.

## Rules

- After a sync, the database holds exactly what the spreadsheets say. An entry that can no longer be read stops counting until it is fixed.
- If more than 10% of a workbook (and more than 5 entries) disappears, the sync stops until you pass `--allow-removals`.
- Only the workbooks in the folder are compared, so syncing 2026 leaves 2025 alone.
- A log keeps its hours when it is renamed in Google Drive. With `--input-dir` a renamed file looks new and would count its hours twice, so keep file names the same.
- If a log is moved or deleted, its hours are kept as last read, and it is listed under **To fix**.
- Dates from another year are not counted. The year comes from **Manage > Years**, or from the file name with `--input-dir`.
- Text such as "Absent" or "No class" is treated as a comment. Clear units such as "30 mins" or "1 hr 15 min" are read as minutes and listed for checking. Anything unclear, such as "30 mins late" or "1:30", is reported as NOT COUNTED.
- Different spellings of a name count as different people.
- Anything that looks wrong is listed by the preview and on the portal's **To fix** tab, with its workbook, tab and cell. The checks are in `sync/checks.py`. The list is rebuilt on every sync, so fixed items disappear.

## Tests

```sh
cd portal && npm run check && npm test
```
