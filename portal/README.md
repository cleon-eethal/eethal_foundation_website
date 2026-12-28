# Volunteer hours portal

Copies volunteer hours from the Google Sheets logs into a Cloudflare D1 database, shows reports from it, and lets admins manage volunteer details.

There are two kinds of data:

- **Hours come from the spreadsheets.** To fix an hour, a name in a log or a team, change the spreadsheet and sync again. Hours cannot be edited in the portal, and can be rebuilt from the spreadsheets at any time.
- **Volunteer details, organizations, teams, certificate designs, the email record and the list of worksheets live only in the database.** They are managed in the portal's **Manage** section. The sync checks names and teams against them, and never changes them. **Deleting the database loses these.** `npm run backup` saves everything.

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

Running it twice does not count hours twice. It uses the local database unless `--target remote` is given, which means production. So the everyday sync, from the repository root, is:

```sh
venv/bin/python portal/sync_to_db.py --from-google --target remote --apply
```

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

## Charts

**Hours reports > Charts** draws the hours that match the filters: over time, from organization to team to activity, by team and month, active volunteers, hours per volunteer, and most hours. Periods of about two months or less are shown by day. Every chart can also be shown as a table.

## Manage organizations and teams

**Manage > Organizations & teams** holds the only valid organizations and teams.

- A log tab belongs to the team with the same name, ignoring capitals, spaces and hyphens. The workbook's own organization is tried first.
- Hours from a tab that matches no team are still counted, but without a team, and are listed under **To fix**.
- After renaming a team, rename its tab in the Google Sheet too.
- A team with volunteers or hours cannot be deleted, nor an organization with teams.

- **Copied on emails** holds each team's class teachers and coordinators. Edit a team, or use **Upload teacher emails** with a file that has `Organization Name`, `Team`, and `Class teachers` or `CC Email` headings. Both email columns are kept as one list. Teams must match exactly, blank cells keep the stored value, and nothing is saved until you confirm.

## Reports and certificates

Under **Hours reports**, choose a period, click a volunteer, then **Report and certificates**. It covers all of that volunteer's teams and activities in the period, whatever the other filters say.

- The report is a PDF with their total, hours by activity, and every session.
- One activity earns that activity's certificate. Several earn one for everything together, then one each.
- Both are made in the browser. Nothing is stored, or sent until you choose to.

**Manage > Certificates** holds the blank designs: one for all activities together, and one for each activity. An activity without its own uses the first. They are landscape A4 images (2000 × 1414), and are kept in the database because this repository and the website are public. The name, hours and dates always go in the same places, set in `assets/js/portal/certificate-image.ts`.

## Email

The same page shows the email that would go out, and can send it with the report and certificates attached. It goes to the volunteer and their parent, copying the teachers of the teams they worked with in that period and the coordinators.

- The subject and message can be changed for that one email before sending. The usual words are under **Manage > Email**.
- **Send a test to me** sends the same email only to the admin who is signed in.
- **Send** asks first. Someone already emailed about any of the same dates is only emailed again after a warning.
- **Hours reports > Send certificates** does this for a group. The filters choose who is listed: at least a team, an activity or a name, and the period. It shows every volunteer's certificates and addresses, and only emails the ones ticked as checked. Emails go out 10 seconds apart, because Gmail limits accounts that send faster. Leaving the page, or the first problem, stops the rest. Anyone already emailed about those dates cannot be ticked; open them to send another.
- A laptop can send tests, but never emails volunteers.
- **Manage > Email** has the Gmail account, the coordinators, the words, and everything that was sent. If a result says "Not sure", look in Gmail's Sent folder.

Emails come from the Gmail account that is connected there. To set that up (once), in the same Google Cloud project as the sign-in:

1. Turn on the **Gmail API**.
2. On the consent screen, under **Data access**, add the scope `https://www.googleapis.com/auth/gmail.send`. The app must be published ("In production"), or the connection stops after 7 days.
3. In the portal, choose **Manage > Email > Connect Gmail** and pick the account to send from. Google warns that the app is not verified; choose **Advanced** to go on. Tick the box that allows sending.

The portal can send from the account but cannot read it. Connect it again after changing that account's password or `GOOGLE_CLIENT_SECRET`. The connection is stored encrypted with that secret.

## Translation worksheets

**Translation > New worksheet** turns a story's PDF from StoryWeaver into a Google Sheet for volunteers and teachers:

1. Choose the PDF. The browser reads the title, pages and description, and works out the link from the file's name. Correct anything that was misread. If the story already has a worksheet in the folder, it shows them and asks before going on. It looks for the StoryWeaver number inside the worksheets, and for the title in their names, so renamed and older ones are found too.
2. **Get AI translations** asks Google and ChatGPT to translate the whole story. After that, only what is needed is sent:
   - **↻ Another version** changes one page from one of them. ChatGPT writes a new version that still fits the story. Google always answers the same text in the same way, so its button switches between its two models.
   - Changing a page's English only clears that page. Undoing the change brings its Tamil back.
   - Anything that failed or changed can be translated by itself, or all together with the button at the end.
3. **Create worksheet** makes the sheet in the Google Drive folder, named with the reading level and the next number, such as `SW2-1701 The Kite`. Verified stories are ticked by hand, and have a star and numbers of their own, such as `*SW2-2087 The Kite`. The next number is one more than the highest in that folder, so an empty folder starts at 1. Volunteers get the folder's own sharing.

**Worksheets made** lists the ones made in the portal.

Every admin uses the same keys, which are set once for each database from the command line. Put everything but the Azure key in `~/.config/eethal/translation.json`, outside this repository:

```json
{
  "google_key_file": "/path/to/service-account-key.json",
  "folder": "https://drive.google.com/drive/folders/...",
  "chatgpt_address": "https://NAME.openai.azure.com",
  "chatgpt_deployment": "gpt-6.2-sol"
}
```

Then run one of these, and paste the Azure key when asked:

```sh
npm run set-translation-keys                  # the sample database
npm run set-translation-keys -- real-2025     # another laptop database
npm run set-translation-keys -- production
```

- Both keys are tried before anything is saved. They are stored encrypted with `GOOGLE_CLIENT_SECRET`, so run this again after changing it. Running it again keeps the folder and model that admins have chosen.
- The Google account may be the one the sync uses. Its project needs the Drive, Sheets and Cloud Translation APIs turned on, and the folder must be shared with it as Editor.
- Admins can change the folder and the ChatGPT deployment under **Manage > Translation**. Models are retired after a year or two; deploy a newer one in Azure and change the name there.
- Suggestions use Google's Translation LLM and Azure, which both charge by use.
- A laptop makes real Google Sheets, in whichever folder it is set to.

## See the data in a browser

```sh
cd portal
npm run dev                  # the sample database
npm run dev -- real-2025     # portal/data/real-2025
```

Open <http://localhost:8787/portal/>. It needs Hugo 0.154.2. It opens without signing in, works only on this computer, and shows a Development banner. To run two worktrees at once, start one with `PORT=8788 npm run dev`; Google sign-in only works on 8787. To try Google sign-in here, add `--login` after `--`; see **Admins and sign-in**.

## Admins and sign-in

Online, only the Google accounts listed under **Manage > Admins** can sign in. The list is checked on every request, so removing someone takes effect at once. A sign-in lasts 7 days.

Add the first admin from the command line. The last word is a laptop database, or `production`:

```sh
npm run add-admin -- name@gmail.com production
```

Google needs to know the site (once). In [Google Cloud](https://console.cloud.google.com/), in a project of its own:

1. Set up the consent screen for external users, with the app name EETHAL Foundation. Publish the app, or only its test users can sign in.
2. Create an **OAuth client ID** for a web application. Add these redirect addresses, using the site's own address in the second:
   - `http://localhost:8787/auth/callback`
   - `https://SITE/auth/callback`
3. Put the client ID and secret in `portal/.dev.vars`, which is never committed, as `GOOGLE_CLIENT_ID=...` and `GOOGLE_CLIENT_SECRET=...` lines. `--login` on a laptop reads them from there.
4. Copy both to Cloudflare: `npm run set-secrets`.

This is not the service account key that the sync uses.

## Laptop and production

Code goes up from the laptop. Real data is edited in production and copied down. Edits are never merged. Run these in `portal/`; the ones that change production ask first.

| Command | What it does |
| --- | --- |
| `npm run deploy -- --dry-run` | Test and build everything, publish nothing |
| `npm run deploy` | Test, build, back up production, update its structure, publish |
| `npm run backup` | Save production to `data/backups` |
| `npm run backup -- real-2025` | Save a laptop database |
| `npm run copy-down` | Replace `data/production-copy` with production |
| `npm run restore -- FILE.sql NAME` | Load a backup into a new laptop database |

- To undo a release, run `npx wrangler rollback`. It does not undo changes to the database structure, so make those in a way the previous version can live with, such as adding a column.
- Cloudflare can also return the database to an earlier moment: `npx wrangler d1 time-travel`.
- Backups hold students' names and emails. They stay on this computer, and are not deleted for you.
- **Production has held the real data since 2026-12-27.** Edit volunteer details, teams and years there. Laptop databases are for development.

## Rules

- After a sync, the database holds exactly what the spreadsheets say. An entry that can no longer be read stops counting until it is fixed.
- If more than 10% of a workbook (and more than 5 entries) disappears, the sync stops until you pass `--allow-removals`.
- Only the workbooks in the folder are compared, so syncing 2026 leaves 2025 alone.
- A log keeps its hours when it is renamed in Google Drive. With `--input-dir` a renamed file looks new and would count its hours twice, so keep file names the same.
- If a log is moved or deleted, its hours are kept as last read, and it is listed under **To fix**.
- Dates from another year are not counted. The year comes from **Manage > Years**, or from the file name with `--input-dir`.
- Dates typed as text are read if they give the year, such as "July 19, '26" or "7/19/2026". Dates in numbers are read the US way, month first. Anything else is reported as NOT COUNTED.
- Text such as "Absent" or "No class" is treated as a comment. Clear units such as "30 mins" or "1 hr 15 min" are read as minutes and listed for checking. Anything unclear, such as "30 mins late" or "1:30", is reported as NOT COUNTED.
- Different spellings of a name count as different people.
- Anything that looks wrong is listed by the preview and on the portal's **To fix** tab, with its workbook, tab and cell. The checks are in `sync/checks.py`. The list is rebuilt on every sync, so fixed items disappear.

## Tests

```sh
cd portal && npm run check && npm test
```
