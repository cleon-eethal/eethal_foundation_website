import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { getPlatformProxy } from "wrangler";
import { allPeriods, histogram, niceStep, periodSize, ticks } from "../../assets/js/portal/chart-data.ts";
import { byActivity, earned, fileName, monthYear } from "../../assets/js/portal/certificates.ts";
import { reportPdf } from "../../assets/js/portal/report-pdf.ts";
import { parts } from "../../assets/js/portal/mail-parts.ts";
import { periodDates } from "../../assets/js/portal/periods.ts";
import { nextSort, sortRows } from "../../assets/js/portal/sort.ts";
import { linkFromFile, readStory, storyNumber } from "../../assets/js/portal/story.ts";
import { CONTACTS, VOLUNTEERS, parseCsv, toCsv, toRows } from "../../assets/js/portal/spreadsheet.ts";
import { message, periodName, programNames } from "../src/mail.ts";
import { isAbout, layout, nextName } from "../src/translation.ts";
import worker from "../src/worker.ts";

const here = import.meta.dirname;
const store = mkdtempSync(join(tmpdir(), "eethal-worker-"));
let proxy: any;

before(async () => {
  proxy = await getPlatformProxy({ configPath: join(here, "../wrangler.jsonc"), persist: { path: store } });
  const schema = readdirSync(join(here, "../migrations")).sort()
    .map((file) => readFileSync(join(here, "../migrations", file), "utf8").replace(/^\s*--.*$/gm, "")).join("\n");
  const seed = `
    INSERT INTO organizations VALUES ('o1','NORTH','NORTH'), ('o2','SOUTH','SOUTH');
    INSERT INTO teams (id, organization_id, name, name_key, activity) VALUES ('t1','o1','One','ONE','Translation'), ('t2','o2','Two','TWO','Spoken English');
    INSERT INTO people VALUES ('p1','Asha Demo','asha demo'), ('p2','Ravi 100% Demo','ravi 100% demo');
    INSERT INTO hours VALUES
      ('k1','LOG','One','B3','p1','t1','2025-01-05',60),
      ('k2','LOG','One','B4','p1','t1','2025-01-12',30),
      ('k3','LOG','Two','C3','p2','t2','2025-01-12',45),
      ('k4','LOG','Two','C4','p2','t2','2025-02-02',15);
    INSERT INTO issues VALUES
      (1,'LOG','One','B4','minutes','6 minutes for Asha Demo','t1','2025-01-12'),
      (2,'LOG','Two','C2','name','Ravi 100% Demo is not in the volunteer info','t2',NULL),
      (3,'LOG','Three','','team','not in Teams Info',NULL,NULL)`;
  const statements = (schema + seed).split(/;\s*(?:\n|$)/).filter((s) => s.trim());
  await proxy.env.DB.batch(statements.map((s) => proxy.env.DB.prepare(s)));
});
after(async () => { await proxy.dispose(); rmSync(store, { recursive: true }); });

const call = (path: string, { host = "localhost:8787", env = {}, method = "GET" } = {}) =>
  worker.fetch(new Request(`http://${host}${path}`, { method }), { ...proxy.env, LOCAL_ADMIN: "test", ...env } as any);
const body = async (path: string): Promise<any> => (await call(path)).json();

test("refuses everyone except the local dev server", async () => {
  assert.equal((await call("/api/report")).status, 200);
  assert.equal((await call("/api/report", { env: { LOCAL_ADMIN: undefined } })).status, 401);
  assert.equal((await call("/api/report", { host: "eethal-portal.example.workers.dev" })).status, 401); // LOCAL_ADMIN never works online
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.equal((await call("/api/report", { method })).status, 403);
    assert.equal((await change(method, "report", {})).status, 405);
  }
});

test("totals by volunteer and team", async () => {
  const { totals, people, teams } = await body("/api/report");
  assert.deepEqual([totals.minutes, totals.entries, totals.people, totals.teams], [150, 4, 2, 2]);
  assert.deepEqual(people.map((p: any) => [p.name, p.minutes]), [["Asha Demo", 90], ["Ravi 100% Demo", 60]]);
  const day = await body("/api/report?from=2025-01-12&to=2025-01-12");
  assert.deepEqual(day.people.map((p: any) => [p.name, p.minutes]), [["Asha Demo", 30], ["Ravi 100% Demo", 45]]); // by name, not hours
  assert.deepEqual(teams.map((t: any) => t.minutes), [90, 60]);
});

test("filters", async () => {
  const minutes = async (query: string) => (await body(`/api/report?${query}`)).totals.minutes;
  assert.equal(await minutes("from=2025-01-12&to=2025-01-12"), 75);
  assert.equal(await minutes("team=t2"), 60);
  assert.equal(await minutes("activity=Translation"), 90);
  assert.equal(await minutes("q=ASHA"), 90);
  assert.equal(await minutes("q=100%25"), 60);
  assert.equal(await minutes("q=%25"), 60); // % is a letter to find, not a wildcard
  assert.equal(await minutes(`q=${encodeURIComponent("' OR 1=1 --")}`), null);
  assert.equal((await call("/api/report?from=January")).status, 400);
});

test("chart data adds up by month or day", async () => {
  const months = (await body("/api/charts")).rows;
  assert.deepEqual(months.map((r: any) => [r.period, r.person_id, r.team_id, r.minutes]), [["2025-01", "p1", "t1", 90], ["2025-01", "p2", "t2", 45], ["2025-02", "p2", "t2", 15]]);
  const days = (await body("/api/charts?by=day&team=t1")).rows;
  assert.deepEqual(days.map((r: any) => [r.period, r.minutes]), [["2025-01-05", 60], ["2025-01-12", 30]]);
  assert.equal((await call("/api/charts", { env: { LOCAL_ADMIN: undefined } })).status, 401);
});

test("chart arithmetic", () => {
  const rows = (...periods: string[]) => periods.map((period) => ({ period, person_id: "p", team_id: null, minutes: 1 }));
  assert.deepEqual(allPeriods(rows("2026-02", "2025-11")), ["2025-11", "2025-12", "2026-01", "2026-02"]); // breaks are kept
  assert.deepEqual(allPeriods(rows("2025-02-27", "2025-03-02")), ["2025-02-27", "2025-02-28", "2025-03-01", "2025-03-02"]);
  assert.deepEqual(allPeriods([]), []);
  assert.equal(periodSize("2025-01-01", "2025-01-31"), "day");
  assert.equal(periodSize("2025-01-01", "2025-12-31"), "month");
  assert.equal(periodSize("", ""), "month");
  assert.deepEqual([niceStep(190, 4), niceStep(8, 8), niceStep(0.5, 4)], [50, 1, 1]);
  assert.deepEqual(ticks(190), [0, 50, 100, 150, 200]);
  assert.deepEqual(ticks(0.5), [0, 1]);
  assert.deepEqual(histogram([0.5, 9.9, 10, 40]), [[0, 5, 1], [5, 10, 1], [10, 15, 1], [15, 20, 0], [20, 25, 0], [25, 30, 0], [30, 35, 0], [35, 40, 0], [40, 45, 1]].map(([from, to, count]) => ({ from, to, count })));
});

test("entries say where they came from", async () => {
  const { entries, more } = await body("/api/entries?person=p1");
  assert.equal(more, false);
  assert.deepEqual(entries.map((e: any) => [e.date, e.minutes, e.source, e.cell]), [["2025-01-12", 30, "LOG", "B4"], ["2025-01-05", 60, "LOG", "B3"]]);
  assert.equal((await call("/api/entries?page=-1")).status, 400);
});

test("issues", async () => {
  const cells = async (query = "") => (await body(`/api/issues?${query}`)).issues.map((i: any) => i.cell);
  assert.deepEqual(await cells(), ["B4", "C2", ""]);
  assert.deepEqual(await cells("team=t1"), ["B4"]);
  assert.deepEqual(await cells("activity=Spoken+English"), ["C2"]);
  assert.deepEqual(await cells("q=ravi"), ["C2"]);
  assert.deepEqual(await cells("from=2025-02-01"), ["C2", ""]); // issues without a date always show
  assert.equal((await call("/api/issues", { env: { LOCAL_ADMIN: undefined } })).status, 401);
});

const change = async (method: string, path: string, data: unknown, headers: Record<string, string> = {}, env = {}) => {
  const response = await worker.fetch(new Request(`http://localhost:8787/api/${path.startsWith("/") || !path ? "volunteers" : ""}${path}`, {
    method, body: JSON.stringify(data), headers: { Origin: "http://localhost:8787", "Content-Type": "application/json", ...headers },
  }), { ...proxy.env, LOCAL_ADMIN: "test", ...env } as any);
  return { status: response.status, body: await response.json() as any };
};
const listed = async () => (await body("/api/volunteers")).volunteers;

test("only a signed-in admin, on the portal itself, can see or change volunteer info", async () => {
  assert.equal((await call("/api/volunteers", { env: { LOCAL_ADMIN: undefined } })).status, 401);
  assert.equal((await call("/api/volunteers", { host: "eethal-portal.example.workers.dev" })).status, 401);
  const someone = { name: "Mallory Demo" };
  assert.equal((await change("POST", "", someone, {}, { LOCAL_ADMIN: undefined })).status, 401);
  assert.equal((await change("POST", "", someone, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await change("POST", "", someone, { "Content-Type": "text/plain" })).status, 403);
  assert.equal((await call("/api/volunteers", { method: "POST" })).status, 403); // no Origin
  assert.deepEqual(await listed(), []);
});

test("add, edit and delete a volunteer", async () => {
  const added = await change("POST", "", { name: "  asha   DEMO ", student_email: "asha@example.com", team_id: "t1" });
  assert.equal(added.status, 200);
  const { id } = added.body;
  let [asha] = await listed();
  assert.deepEqual([asha.name, asha.minutes, asha.organization, asha.team], ["asha DEMO", 90, "NORTH", "One"]); // hours are found by name
  assert.equal((await change("POST", "", { name: "Asha Demo" })).status, 409);
  assert.equal((await change("PUT", `/${id}`, { name: "Asha Demo", student_email: "" })).status, 200);
  [asha] = await listed();
  assert.deepEqual([asha.name, asha.student_email, asha.team], ["Asha Demo", "", "One"]);
  for (const bad of [{ name: "" }, { name: "=1+1" }, { student_email: "a@b.com, c@d.com" }, { parent_email: "nope" }, { name: 5 }, { name: "x".repeat(201) }, { team_id: "nope" }, { team_id: 5 }]) {
    assert.equal((await change("PUT", `/${id}`, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await change("PUT", "/unknown", { name: "X" })).status, 404);
  assert.equal((await change("DELETE", `/${id}`, {})).status, 200);
  assert.equal((await change("DELETE", `/${id}`, {})).status, 404);
  assert.deepEqual(await listed(), []);
  assert.equal((await body("/api/report?person=p1")).totals.minutes, 90); // hours are kept
});

test("upload previews first, then adds and updates without erasing", async () => {
  const rows = [{ row: 2, name: "Asha Demo", student_email: "asha@example.com", team: "One" }, { row: 3, name: "O'Brien \"Q\" Demo" }];
  const preview = await change("POST", "/upload", { rows, apply: false });
  assert.deepEqual([preview.body.saved, preview.body.added.length], [false, 2]);
  assert.deepEqual(await listed(), []);
  assert.equal((await change("POST", "/upload", { rows, apply: true })).body.saved, true);
  assert.equal((await change("POST", "/upload", { rows, apply: false })).body.unchanged, 2);

  const update = await change("POST", "/upload", { rows: [{ name: "ASHA DEMO", student_email: "", organization: "south", team: "two" }], apply: true });
  assert.deepEqual([update.body.added.length, update.body.absent], [0, 1]);
  assert.deepEqual(update.body.changed, [{ name: "ASHA DEMO", changes: ["Name: Asha Demo → ASHA DEMO", "Team: NORTH / One → SOUTH / Two"] }]);
  assert.deepEqual((await listed()).map((v: any) => [v.name, v.student_email, v.team]), [["ASHA DEMO", "asha@example.com", "Two"], ["O'Brien \"Q\" Demo", "", ""]]);
});

test("one bad row stops the whole upload", async () => {
  const before = await listed();
  const { body: result } = await change("POST", "/upload", { apply: true, rows: [
    { row: 2, name: "New Demo" }, { row: 3, name: "new demo" }, { row: 4, team: "One" }, { row: 5, name: "Bad Demo", parent_email: "nope" },
    { row: 6, name: "A Demo", organization: "NORTH", team: "Two" }, { row: 7, name: "B Demo", organization: "Nroth", team: "One" },
    { row: 8, name: "C Demo", organization: "NORTH" }, { row: 9, name: "D Demo", team: "Nine" }] });
  assert.equal(result.saved, false);
  assert.deepEqual(result.problems.map((p: any) => p.row), [3, 4, 5, 6, 7, 8, 9]);
  assert.match(result.problems[3].message, /“Two” is not a team in NORTH. Its teams: One/);
  assert.match(result.problems[4].message, /“Nroth” is not an organization/);
  assert.deepEqual(await listed(), before);
  assert.equal((await change("POST", "/upload", { rows: [] })).status, 400);
});

test("a large upload is one statement", async () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({ name: `Bulk Demo ${i}` }));
  assert.equal((await change("POST", "/upload", { rows, apply: true })).body.added.length, 1000);
});

test("spreadsheet files", () => {
  const { rows, ignored } = toRows(parseCsv('\ufeffStudent Name,Student’s Email,Shirt,Certificate\r\n"Demo, ""Asha""\nA",a@example.com,M,TRUE\r\n,,,FALSE\r\nRavi Demo,,,no\r\n'), VOLUNTEERS);
  assert.deepEqual(rows, [{ row: 2, name: 'Demo, "Asha"\nA', student_email: "a@example.com" }, { row: 4, name: "Ravi Demo" }]);
  assert.deepEqual(ignored, ["Shirt", "Certificate"]);
  assert.throws(() => toRows([["Email"], ["x"]], VOLUNTEERS), /Student Name/);
  assert.throws(() => toRows([["Name", "Student Name"]], VOLUNTEERS), /Two columns/);
  const volunteer = { name: 'அமுதா, "A"', student_email: "a@example.com", parent_email: "p@example.com", organization: "NORTH", team: "One" };
  assert.deepEqual(toRows(parseCsv(toCsv([volunteer])), VOLUNTEERS).rows, [{ row: 2, ...volunteer }]);
});

test("teacher emails for each team", async () => {
  const contacts = async () => Object.fromEntries((await body("/api/teams")).teams.map((t: any) => [t.id, t.cc_emails]));
  // The heading of the real file ends in a space, and both email columns count.
  const { rows, ignored } = toRows(parseCsv("Organization Name,Team,Class teachers ,Link,CC Email\r\nNorth,ONE,a@example.com,x,B@example.com; a@example.com\r\nSouth,Two,,,\r\n"), CONTACTS);
  assert.deepEqual(ignored, ["Link"]);
  const upload = async (given: unknown, apply: boolean) => (await change("POST", "teams/upload", { rows: given, apply })).body;
  assert.deepEqual((await upload(rows, false)).changed, [{ name: "NORTH / One", changes: ["blank → a@example.com, B@example.com"] }]);
  assert.deepEqual(await contacts(), { t1: "", t2: "" }); // a preview saves nothing
  assert.equal((await upload(rows, true)).saved, true);
  assert.deepEqual(await contacts(), { t1: "a@example.com, B@example.com", t2: "" });
  assert.deepEqual((await upload([{ row: 2, organization: "NORTH", team: "One" }], true)).unchanged, 1); // blank keeps what is stored

  // Team names must match exactly: "One 0" is not "One". One bad row stops the upload.
  const bad = await upload([{ row: 2, organization: "SOUTH", team: "Two", cc_emails: "c@example.com" }, { row: 3, organization: "NORTH", team: "One 0", cc_emails: "c@example.com" },
    { row: 4, organization: "NORTH", team: "One", cc_emails: "not an email" }], true);
  assert.deepEqual([bad.saved, bad.problems.map((p: any) => p.row)], [false, [3, 4]]);
  assert.equal((await contacts()).t2, "");

  const team = { organization_id: "o1", name: "One", activity: "Translation" };
  await change("PUT", "teams/t1", team);
  assert.equal((await contacts()).t1, "a@example.com, B@example.com"); // not mentioned, so kept
  assert.equal((await change("PUT", "teams/t1", { ...team, cc_emails: "x@y" })).status, 400);
  await change("PUT", "teams/t1", { ...team, cc_emails: "" });
  assert.equal((await contacts()).t1, "");
});

test("blank certificates are for admins only", async () => {
  const image = "data:image/jpeg;base64,/9j/4AAQ";
  assert.equal((await change("PUT", "designs", { activity: "Spoken English", image })).status, 200);
  assert.deepEqual((await body("/api/designs")).designs.map((d: any) => [d.activity_key, d.updated_by]), [["spoken english", "test"]]);
  assert.equal((await body("/api/designs?image=1&activity=SPOKEN%20English")).image, image);
  assert.equal((await call("/api/designs?image=1&activity=")).status, 404);
  assert.equal((await call("/api/designs?image=1&activity=Spoken%20English", { env: { LOCAL_ADMIN: undefined } })).status, 401);
  for (const wrong of ["data:image/svg+xml;base64,AAAA", "https://example.com/a.jpg", 7, undefined]) assert.equal((await change("PUT", "designs", { activity: "", image: wrong })).status, 400);
  assert.equal((await change("PUT", "designs", { activity: "", image: `data:image/jpeg;base64,${"A".repeat(1_800_000)}` })).status, 413);
  assert.equal((await change("DELETE", "designs", { activity: "Spoken English" })).status, 200);
  assert.deepEqual((await body("/api/designs")).designs, []);
});

test("one volunteer's hours, for a report", async () => {
  const { name, entries } = await body("/api/person?person=p1&from=2025-01-06&to=2025-12-31&team=t2");
  assert.equal(name, "Asha Demo");
  assert.deepEqual(entries, [{ date: "2025-01-12", organization: "NORTH", team: "One", activity: "Translation", minutes: 30 }]); // only dates apply
  assert.equal((await call("/api/person")).status, 404);
  assert.equal((await call("/api/person?person=p1", { env: { LOCAL_ADMIN: undefined } })).status, 401);
});

test("which certificates are earned", () => {
  const work = (date: string, activity: string | null, minutes: number) => ({ date, organization: "NORTH", team: activity && "One", activity, minutes });
  const [mar, jan, feb] = [work("2025-03-02", "Translation", 60), work("2025-01-05", "Translation", 30), work("2025-02-01", "Spoken English", 120)];
  assert.deepEqual(earned([mar, jan]), [{ activity: "Translation", minutes: 90, first: "2025-01-05", last: "2025-03-02" }]);
  assert.deepEqual(earned([mar, jan, feb]).map((c) => [c.activity, c.minutes]), [[null, 210], ["Spoken English", 120], ["Translation", 90]]);
  // Hours without a team are in the total, so one certificate would not tell the whole story.
  assert.deepEqual(earned([mar, work("2025-03-09", null, 15)]).map((c) => [c.activity, c.minutes]), [[null, 75], ["Translation", 60]]);
  assert.deepEqual([earned([]), byActivity([])], [[], []]);
  assert.equal(monthYear("2025-12-31"), "Dec 2025");
  assert.equal(fileName("Asha / Demo", "", "certificate"), "Asha_Demo_certificate");
});

test("the PDF report", async () => {
  const work = Array.from({ length: 80 }, (_, i) => ({ date: "2025-01-05", organization: "NORTH", team: "One (A)", activity: i % 2 ? "Translation" : "Spoken English", minutes: 45 }));
  const file = await reportPdf("José Demo", work, new Date(2025, 11, 27)).toBlob().text();
  assert.match(file, /^%PDF-1\.4\n/);
  assert.match(file, /\(Jos\\351 Demo\)/);
  assert.match(file, /\(60\.00\)/);
  assert.match(file, /\(Page 3 of 3\)/);
  assert.equal(file.match(/One \\\(A\\\)/g)!.length, 81); // each session, and the list of teams
  // Every object is where the index says it is.
  const table = Number(/startxref\n(\d+)/.exec(file)![1]);
  assert.equal(file.slice(table, table + 4), "xref");
  [...file.slice(table).matchAll(/^(\d{10}) 00000 n/gm)].forEach(([, at], i) => assert.ok(file.slice(Number(at)).startsWith(`${i + 1} 0 obj`)));
  assert.throws(() => reportPdf("அமுதா", work, new Date()), /cannot show/); // never a wrong name
});

test("manage organizations and teams", async () => {
  const all = async () => body("/api/teams");
  const ok = async (method: string, path: string, data: unknown = {}) => assert.equal((await change(method, path, data)).status, 200, `${method} ${path}`);
  const refused = async (status: number, method: string, path: string, data: unknown = {}) => assert.equal((await change(method, path, data)).status, status, `${method} ${path}`);
  assert.equal((await call("/api/teams", { env: { LOCAL_ADMIN: undefined } })).status, 401);
  assert.equal((await change("POST", "organizations", { name: "X" }, { Origin: "https://evil.example" })).status, 403);

  await ok("POST", "organizations", { name: " கிழக்கு  East " });
  const east = (await all()).organizations.find((o: any) => o.name === "கிழக்கு East").id;
  await refused(409, "POST", "organizations", { name: "north" });
  await refused(400, "POST", "organizations", { name: " " });

  await ok("POST", "teams", { organization_id: east, name: "Lotus - 1", activity: "Art" });
  await refused(409, "POST", "teams", { organization_id: east, name: "LOTUS 1", activity: "Art" });
  await ok("POST", "teams", { organization_id: "o1", name: "Lotus - 1", activity: "Art" }); // same name elsewhere is fine
  await refused(409, "POST", "teams", { organization_id: "nope", name: "New", activity: "Art" });
  await refused(400, "POST", "teams", { organization_id: east, name: " - ", activity: "Art" });
  await refused(400, "POST", "teams", { organization_id: east, name: "New", activity: "" });

  await refused(409, "DELETE", "organizations/o1"); // has teams
  await refused(409, "DELETE", "teams/t1"); // has hours
  await refused(404, "DELETE", "teams/unknown");
  assert.deepEqual((await all()).teams.filter((t: any) => t.id === "t2").map((t: any) => [t.entries, t.volunteers]), [[2, 1]]);

  // A rename shows up everywhere at once.
  await ok("PUT", "teams/t2", { organization_id: "o2", name: "Second", activity: "Spoken English" });
  await ok("PUT", "organizations/o2", { name: "Southside" });
  const asha = (await listed()).find((v: any) => v.name === "ASHA DEMO");
  assert.deepEqual([asha.organization, asha.team], ["Southside", "Second"]);

  const lotus = (await all()).teams.find((t: any) => t.organization_id === east).id;
  await ok("DELETE", `teams/${lotus}`);
  await ok("DELETE", `organizations/${east}`);
});

test("hours without a valid team are still reported", async () => {
  await proxy.env.DB.prepare("INSERT INTO hours VALUES ('k5','LOG','Nine','D4','p1',NULL,'2025-03-02',10)").run();
  const { totals, teams } = await body("/api/report");
  assert.deepEqual([totals.minutes, totals.teams, teams.length, teams.reduce((n: number, t: any) => n + t.minutes, 0)], [160, 2, 3, 160]);
  assert.equal((await body("/api/entries?from=2025-03-01")).entries[0].team, null);
});

test("manage years", async () => {
  const folder = (id: string) => `https://drive.google.com/drive/u/0/folders/${id}?usp=sharing`;
  const status = async (method: string, path: string, data: unknown = {}) => (await change(method, path, data)).status;
  assert.equal(await status("POST", "years", { year: 2025, folder: folder("abcdefghij_1"), active: true }), 200);
  assert.equal(await status("POST", "years", { year: 2025, folder: folder("abcdefghij_2"), active: true }), 409);
  assert.equal(await status("POST", "years", { year: 2026, folder: folder("abcdefghij_1"), active: true }), 409);
  for (const bad of ["abcdefghij", "http://drive.google.com/drive/folders/abcdefghij", "https://evil.example/https://drive.google.com/folders/abcdefghij", "https://docs.google.com/spreadsheets/d/abcdefghij", ""]) {
    assert.equal(await status("POST", "years", { year: 2026, folder: bad, active: true }), 400, bad);
  }
  assert.equal(await status("POST", "years", { year: "2026", folder: folder("abcdefghij_3"), active: true }), 400);
  assert.equal(await status("PUT", "years/2025", { folder: folder("abcdefghij_4"), active: false }), 200);
  assert.equal(await status("PUT", "years/2030", { folder: folder("abcdefghij_5"), active: false }), 404);
  await proxy.env.DB.prepare("INSERT INTO logs VALUES ('g1', 2025, 'Log', 'LOG', 'read', '')").run();
  const { years, logs } = await body("/api/years");
  assert.deepEqual(years, [{ year: 2025, folder_id: "abcdefghij_4", active: 0 }]);
  assert.deepEqual(logs.map((l: any) => [l.name, l.entries]), [["Log", 5]]);
  assert.equal((await body("/api/issues")).issues[0].google_id, "g1");
  assert.equal(await status("DELETE", "years/2025"), 200);
  assert.deepEqual((await body("/api/years")).logs, []);
  assert.ok((await body("/api/report")).totals.minutes > 0); // hours are kept
});

test("report periods", () => {
  const range = (period: string, ...day: [number, number, number]) => Object.values(periodDates(period, new Date(...day, 23, 59)) ?? {});
  assert.deepEqual(range("this-year", 2026, 11, 31), ["2026-01-01", "2026-12-31"]);
  assert.deepEqual(range("last-year", 2026, 0, 1), ["2025-01-01", "2025-12-31"]);
  assert.deepEqual(range("this-month", 2028, 1, 10), ["2028-02-01", "2028-02-29"]);
  assert.deepEqual(range("this-month", 2026, 11, 27), ["2026-12-01", "2026-12-31"]);
  assert.deepEqual(range("all", 2026, 0, 1), ["", ""]);
  assert.equal(periodDates("custom"), null);
});

test("entries sort on the server, across pages", async () => {
  const sorted = async (sort: string, order: string) => (await body(`/api/entries?sort=${sort}&order=${order}`)).entries;
  for (const [sort, value] of Object.entries({ date: (e: any) => e.date, name: (e: any) => e.name.toLowerCase(), minutes: (e: any) => e.minutes })) {
    const up = (await sorted(sort, "asc")).map(value);
    assert.ok(new Set(up).size > 1);
    assert.deepEqual(up, sortRows(up, (v: any) => v, false));
    assert.deepEqual((await sorted(sort, "desc")).map(value), sortRows(up, (v: any) => v, true));
  }
  for (const sort of ["team", "activity", "source"]) assert.ok((await sorted(sort, "asc")).length);
  for (const sort of ["h.minutes", "toString"]) assert.equal((await call(`/api/entries?sort=${sort}`)).status, 400);
});

test("sorting report tables", () => {
  const rows = [{ n: "b", v: 9 }, { n: "A", v: 100 }, { n: "", v: null }, { n: "LATS - 10", v: 9 }, { n: "LATS - 2", v: 0 }];
  const names = (value: (r: any) => any, descending: boolean) => sortRows(rows, value, descending).map((r) => r.n);
  assert.deepEqual(names((r) => r.n, false), ["A", "b", "LATS - 2", "LATS - 10", ""]);
  assert.deepEqual(names((r) => r.n, true), ["LATS - 10", "LATS - 2", "b", "A", ""]);
  assert.deepEqual(names((r) => r.v, true), ["A", "b", "LATS - 10", "LATS - 2", ""]); // ties keep their order
  assert.deepEqual(nextSort({ column: "name", descending: false }, "hours", true), { column: "hours", descending: true });
  assert.deepEqual(nextSort({ column: "hours", descending: true }, "hours", true), { column: "hours", descending: false });
});

// Google sign-in, with Google's side played by a made-up answer.
const SITE = "https://eethal-portal.example.workers.dev";
const google = { LOCAL_ADMIN: undefined, GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "secret" };
const visit = (path: string, { cookie = "", method = "GET", env = {}, headers = {}, data = undefined as unknown } = {}) =>
  worker.fetch(new Request(`${SITE}${path}`, {
    method, headers: { Cookie: cookie, ...(method === "GET" ? {} : { Origin: SITE, "Content-Type": "application/json" }), ...headers }, body: method === "GET" ? undefined : JSON.stringify(data ?? {}),
  }), { ...proxy.env, ...google, ...env } as any);
const cookieFrom = (response: Response, name: string) => response.headers.getSetCookie().find((c) => c.startsWith(`__Host-${name}=`))?.split(";")[0] ?? "";

/** Sign in as email. Change claims, or what comes back from Google, to try a bad sign-in. */
async function signIn(email: string, { claims = {}, state = "", cookie = "", status = 200 } = {}): Promise<Response> {
  const started = await visit("/auth/login");
  const asked = new URL(started.headers.get("Location")!).searchParams;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (address: string, init: any) => {
    assert.equal(address, "https://oauth2.googleapis.com/token");
    assert.deepEqual([init.body.get("code"), init.body.get("client_secret"), init.body.get("redirect_uri")], ["one-time", "secret", `${SITE}/auth/callback`]);
    const { createHash } = await import("node:crypto");
    assert.equal(createHash("sha256").update(init.body.get("code_verifier")).digest("base64url"), asked.get("code_challenge"));
    const payload = { iss: "https://accounts.google.com", aud: "client", nonce: asked.get("nonce"), exp: Date.now() / 1000 + 60, email, email_verified: true, ...claims };
    return Response.json({ id_token: `x.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.x` }, { status });
  }) as any;
  const quiet = console.error;
  console.error = () => {};
  try {
    return await visit(`/auth/callback?code=one-time&state=${state || asked.get("state")}`, { cookie: cookie || cookieFrom(started, "portal-signin") });
  } finally {
    globalThis.fetch = realFetch;
    console.error = quiet;
  }
}

test("only listed Google accounts can sign in", async () => {
  await proxy.env.DB.prepare("INSERT INTO admins VALUES ('a1', 'asha@example.com', datetime('now'), 'test')").run();
  const login = await visit("/auth/login");
  const asked = new URL(login.headers.get("Location")!);
  assert.equal(asked.origin, "https://accounts.google.com");
  assert.equal(asked.searchParams.get("scope"), "openid email");

  const ok = await signIn("Asha@Example.com");
  assert.equal(ok.headers.get("Location"), "/portal/");
  const full = ok.headers.getSetCookie().find((c) => c.startsWith("__Host-portal-session="))!;
  for (const part of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) assert.ok(full.includes(part));
  const cookie = cookieFrom(ok, "portal-session");
  const options: any = await (await visit("/api/options", { cookie })).json();
  assert.deepEqual([options.user, options.development, options.canSignOut], ["asha@example.com", false, true]);
  const stored = await proxy.env.DB.prepare("SELECT token_hash FROM sessions").first("token_hash");
  assert.ok(!cookie.includes(stored)); // a copy of the database cannot be used to sign in

  const refused = async (result: Promise<Response>, why: string) => {
    const response = await result;
    assert.equal(response.headers.get("Location"), `/portal/?signin=${why}`);
    assert.equal(cookieFrom(response, "portal-session"), "");
  };
  await refused(signIn("stranger@example.com"), "denied");
  await refused(signIn("asha@example.com", { state: "other" }), "failed");
  await refused(signIn("asha@example.com", { cookie: "none=1" }), "failed");
  await refused(signIn("asha@example.com", { status: 400 }), "failed");
  for (const claims of [{ aud: "another-app" }, { iss: "https://evil.example" }, { nonce: "old" }, { exp: 1 }, { email_verified: false }, { email: undefined }]) {
    await refused(signIn("asha@example.com", { claims }), "failed");
  }
  await refused(visit("/auth/login", { env: { GOOGLE_CLIENT_SECRET: undefined } }), "setup");
  assert.equal((await visit("/api/report", { cookie: "__Host-portal-session=guess" })).status, 401);
  assert.equal((await visit("/api/report", { cookie: cookie.replace("__Host-", "") })).status, 401);
  assert.equal((await visit("/auth/other")).status, 404);
});

test("sessions end on sign-out, after a week, and when an admin is removed", async () => {
  const works = async (cookie: string) => (await visit("/api/report", { cookie })).status === 200;
  const enter = async (email: string) => cookieFrom(await signIn(email), "portal-session");

  const first = await enter("asha@example.com");
  const second = await enter("asha@example.com");
  assert.equal((await visit("/auth/logout", { method: "POST", cookie: first, headers: { Origin: "https://evil.example" } })).status, 403);
  assert.ok(await works(first));
  assert.equal((await visit("/auth/logout", { method: "POST", cookie: first })).status, 200);
  assert.deepEqual([await works(first), await works(second)], [false, true]);
  await proxy.env.DB.prepare("UPDATE sessions SET expires_at = datetime('now', '-1 second')").run();
  assert.equal(await works(second), false);

  const asha = await enter("asha@example.com");
  const admins = async () => ((await (await visit("/api/admins", { cookie: asha })).json()) as any).admins;
  const add = async (email: unknown) => (await visit("/api/admins", { method: "POST", cookie: asha, data: { email } })).status;
  const remove = async (id: string, cookie = asha) => (await visit(`/api/admins/${id}`, { method: "DELETE", cookie })).status;
  assert.equal(await remove("a1"), 409); // the only one
  assert.ok(await works(asha)); // and still signed in
  assert.deepEqual([await add(" Ravi@Example.com "), await add("ravi@example.com"), await add(""), await add("nope"), await add(5)], [200, 409, 400, 400, 400]);
  const ravi = (await admins()).find((a: any) => a.email === "ravi@example.com");
  assert.equal(ravi.added_by, "asha@example.com");
  const theirs = await enter("ravi@example.com");
  assert.ok(await works(theirs));
  assert.equal(await remove(ravi.id), 200);
  assert.equal(await works(theirs), false); // at once
  assert.equal(await remove(ravi.id), 404);
  assert.equal((await visit("/api/admins")).status, 401);
});

/** Stand in for Google while run() works. Nothing here reaches the internet. */
async function withGoogle<T>(run: () => Promise<T>, { gmail = () => Response.json({ id: "m1" }) as Response | Promise<Response>, token = {} as object } = {}): Promise<{ result: T; sent: string[] }> {
  const realFetch = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = (async (address: string, init: any) => {
    if (address === "https://oauth2.googleapis.com/token") {
      assert.deepEqual([init.body.get("grant_type"), init.body.get("refresh_token"), init.body.get("client_secret")], ["refresh_token", "keep-me", "secret"]);
      return Response.json({ access_token: "short", ...token });
    }
    assert.equal(address, "https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media");
    assert.deepEqual([init.headers.Authorization, init.headers["Content-Type"]], ["Bearer short", "message/rfc822"]);
    sent.push(init.body);
    return gmail();
  }) as any;
  try {
    return { result: await run(), sent };
  } finally {
    globalThis.fetch = realFetch;
  }
}

test("connect a Gmail account", async () => {
  const cookie = cookieFrom(await signIn("asha@example.com"), "portal-session");
  assert.equal((await visit("/auth/gmail")).headers.get("Location"), "/portal/"); // only admins may start
  const comeBack = async (answer: object, who = cookie) => {
    const started = await visit("/auth/gmail", { cookie });
    const asked = new URL(started.headers.get("Location")!).searchParams;
    assert.deepEqual([asked.get("scope"), asked.get("access_type")], ["openid email https://www.googleapis.com/auth/gmail.send", "offline"]);
    const payload = { iss: "https://accounts.google.com", aud: "client", nonce: asked.get("nonce"), exp: Date.now() / 1000 + 60, email: "Office@example.org", email_verified: true };
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => Response.json({ id_token: `x.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.x`, scope: "openid https://www.googleapis.com/auth/gmail.send", refresh_token: "keep-me", ...answer })) as any;
    try {
      const done = await visit(`/auth/callback?code=c&state=${asked.get("state")}`, { cookie: `${who}; ${cookieFrom(started, "portal-signin")}` });
      assert.equal(cookieFrom(done, "portal-session"), ""); // connecting an account does not sign anyone in
      return done.headers.get("Location");
    } finally {
      globalThis.fetch = realFetch;
    }
  };
  const account = async () => ((await (await visit("/api/mail", { cookie })).json()) as any).account;
  assert.equal(await comeBack({ scope: "openid email" }), "/portal/?gmail=refused"); // the box was not ticked
  assert.equal(await comeBack({}, "none=1"), "/portal/");
  assert.equal(await account(), null);
  assert.equal(await comeBack({}), "/portal/?gmail=connected");
  const { email, connected_by, ...rest } = await account();
  assert.deepEqual([email, connected_by, Object.keys(rest)], ["office@example.org", "asha@example.com", ["connected_at"]]); // the token never leaves the server
  assert.ok(!(await proxy.env.DB.prepare("SELECT token FROM mail_account").first("token")).includes("keep-me"));
  assert.equal((await visit("/api/mail")).status, 401);
});

test("email a volunteer", async () => {
  const cookie = cookieFrom(await signIn("asha@example.com"), "portal-session");
  await proxy.env.DB.batch([
    "INSERT INTO organizations VALUES ('m','MAIL','MAIL')",
    "INSERT INTO teams (id, organization_id, name, name_key, activity, cc_emails) VALUES ('m1','m','Mail - 1','MAIL1','Translation','t1@example.com, Parent@example.com'), ('m10','m','Mail - 10','MAIL10','Spoken English','t10@example.com')",
    "INSERT INTO people VALUES ('mp','Mala Demo','mala demo')",
    "INSERT INTO volunteers (id, name, name_key, student_email, parent_email, team_id, updated_at, updated_by) VALUES ('mv','Mala Demo','mala demo','mala@example.com','parent@example.com','m10','','')",
    "INSERT INTO hours VALUES ('mh1','LOG','x','A1','mp','m1','2024-03-01',60), ('mh2','LOG','x','A2','mp','m10','2025-03-01',60)",
  ].map((sql) => proxy.env.DB.prepare(sql)));
  assert.equal((await visit("/api/mail", { method: "PUT", cookie, data: { coordinators: "c@example.com; T10@example.com", subject: "For {name}", body: "Dear {name},\r\n{programs}, {period}. $& \\" } })).status, 200);
  assert.equal((await visit("/api/mail", { method: "PUT", cookie, data: { coordinators: "", subject: "x", body: "Dear {nmae}" } })).status, 400);

  const year = { from: "2025-01-01", to: "2025-12-31" };
  const preview = async (dates: Record<string, string>) => (await visit(`/api/mail/preview?${new URLSearchParams({ person: "mp", ...dates })}`, { cookie })).json() as any;
  // Mail - 10's teachers, and never Mail - 1's.
  const shown = await preview(year);
  assert.deepEqual([shown.recipients, shown.copied], [["mala@example.com", "parent@example.com"], ["t10@example.com", "c@example.com"]]);
  assert.deepEqual([shown.subject, shown.body, shown.testOnly], ["For Mala Demo", "Dear Mala Demo,\nSpoken English program, 2025. $& \\", false]);
  const both = await preview({});
  assert.deepEqual(both.copied, ["t10@example.com", "t1@example.com", "c@example.com"]); // a parent who teaches gets one copy
  assert.match(both.body, /Spoken English and Translation programs, Mar 2024 to Mar 2025/);

  const boundary = "portal-0123456789abcdef0123";
  const files = parts([{ name: "Mala_Demo.pdf", type: "application/pdf", base64: Buffer.from("x".repeat(100)).toString("base64") }], boundary);
  const post = async (data: object, { host = SITE, body = `${JSON.stringify({ person: "mp", ...year, recipients: shown.recipients, copied: shown.copied, boundary, ...data })}\n${files}`, env = {}, headers = {} } = {}) => {
    const response = await worker.fetch(new Request(`${host}/api/mail/send`, { method: "POST", body, headers: { Cookie: cookie, Origin: host, "Content-Type": "application/x-portal-mail", ...headers } }), { ...proxy.env, ...google, ...env } as any);
    return { status: response.status, body: await response.json() as any };
  };
  const log = async () => ((await (await visit("/api/mail", { cookie })).json()) as any).log.map((m: any) => [m.test, m.status, m.recipients]);

  // A test goes only to the admin, and is what happens unless a real email is asked for.
  const trial = await withGoogle(() => post({}));
  assert.deepEqual([trial.result.status, trial.result.body.recipients], [200, ["asha@example.com"]]);
  assert.match(trial.sent[0], /^From: Eethal Foundation <office@example\.org>\r\nTo: asha@example\.com\r\nSubject: \[TEST\] For Mala Demo\r\n/);

  // Words changed for one email go out as typed, and the usual ones stay as they were.
  const own = await withGoogle(() => post({ subject: "Well done, {name}", body: "Dear Mala,\n\nநன்றி" }));
  assert.match(own.sent[0], /Subject: \[TEST\] Well done, Mala Demo\r\n/);
  const plain = Buffer.from(own.sent[0].split("\r\n\r\n")[2].split("\r\n--")[0], "base64").toString();
  assert.ok(plain.endsWith("Dear Mala,\r\n\r\nநன்றி"));
  assert.equal((await preview(year)).subject, "For Mala Demo");
  await proxy.env.DB.prepare("DELETE FROM mail_log WHERE rowid = (SELECT max(rowid) FROM mail_log)").run();

  // Refused before Gmail is asked.
  const refused = async (status: number, attempt: Promise<any> | (() => Promise<any>)) => {
    const { result, sent } = await withGoogle(async () => (typeof attempt === "function" ? attempt() : attempt));
    assert.deepEqual([result.status, sent.length], [status, 0], result.body.error);
  };
  await refused(409, () => post({ test: false, recipients: ["someone@example.com"] })); // not what is stored now
  await refused(403, () => post({ test: false }, { headers: { Origin: "https://evil.example" } }));
  await refused(403, () => post({ test: false }, { host: "http://localhost:8787", env: { LOCAL_ADMIN: "test" } })); // a laptop never emails volunteers
  await refused(400, () => post({ test: false }, { body: `${JSON.stringify({ person: "mp", ...year, test: false, boundary })}\n` }));
  await refused(400, () => post({ boundary: "x" }));
  await refused(400, () => post({ test: false, subject: "Hello", body: "  " }));
  await refused(400, () => post({ test: false, subject: "", body: "Hello" }));
  await refused(409, () => withGoogle(() => post({ test: false }), { token: { access_token: undefined, error: "invalid_grant" } }).then((r) => r.result));
  assert.deepEqual(await log(), [[1, "sent", "asha@example.com"]]);

  // Gmail refuses: it can be tried again. Gmail breaks: nobody knows, so it cannot without saying so.
  const real = (gmail: () => Response | Promise<Response>, data = {}) => withGoogle(() => post({ test: false, ...data }), { gmail });
  assert.equal((await real(() => Response.json({ error: { message: "Invalid To header" } }, { status: 400 }))).result.status, 502);
  const { result, sent } = await real(() => Response.json({ id: "m" }));
  assert.equal(result.status, 200);
  assert.match(sent[0], /\r\nTo: mala@example\.com,\r\n parent@example\.com\r\nCc: t10@example\.com,\r\n c@example\.com\r\n/);
  assert.ok(sent[0].endsWith(`\r\n--${boundary}--\r\n`));
  const again = await real(() => Response.json({}));
  assert.deepEqual([again.result.status, again.sent.length], [409, 0]);
  assert.equal((await real(() => Promise.reject(new Error("cut off")), { again: true })).result.status, 502);
  assert.deepEqual((await log()).map((m: any) => m.slice(0, 2)), [[0, "sending"], [0, "sent"], [0, "failed"], [1, "sent"]]);

  // Two clicks at once send one email.
  await proxy.env.DB.prepare("DELETE FROM mail_log").run();
  const twice = await withGoogle(() => Promise.all([post({ test: false }), post({ test: false })]));
  assert.deepEqual([twice.result.map((r) => r.status).sort(), twice.sent.length], [[200, 409], 1]);

  assert.equal((await visit("/api/mail", { method: "DELETE", cookie })).status, 200);
  await refused(409, () => post({}));
});

test("the parts of an email", () => {
  assert.equal(periodName("2025-01-05", "2025-12-07"), "2025");
  assert.equal(periodName("2025-11-05", "2026-02-07"), "Nov 2025 to Feb 2026");
  assert.deepEqual([[], ["A"], ["A", "B"], ["A", "B", "C"]].map(programNames), ["volunteer programs", "A program", "A and B programs", "A, B and C programs"]);
  const text = message("o@example.org", ["a@example.com"], [], "அமுதா அவர்களுக்கு நன்றி, வாழ்த்துகள்", "வணக்கம்\nHello", "b".repeat(20), parts([{ name: "José's.pdf", type: "application/pdf", base64: "QUJD".repeat(60) }], "b".repeat(20)));
  assert.match(text, /^[\x20-\x7e\r\n]*$/);
  assert.ok(text.split("\r\n").every((line) => line.length <= 200 && !line.includes("\n")));
  const subject = [...text.matchAll(/=\?UTF-8\?B\?(.+?)\?=/g)].map(([, piece]) => Buffer.from(piece, "base64").toString()).join("");
  assert.equal(subject, "அமுதா அவர்களுக்கு நன்றி, வாழ்த்துகள்");
  assert.match(text, /filename\*=UTF-8''Jos%C3%A9%27s\.pdf/);
});

test("find the story in a PDF's text", () => {
  const cover = "The Red\nKite\nAuthor: A. Demo\nIllustrator: B. Demo";
  const back = ["This book was made possible by Pratham Books' StoryWeaver platform.", "This is a Level 2 book.\n(English)\nThe Red Kite A kite wants\nto fly.\nPratham Books goes digital to weave"];
  assert.deepEqual(readStory([cover, "A kite sat\non a roof.\n2/4", "3/4", "It had 1/2 a tail.\n4/4", ...back]), {
    title: "The Red Kite", level: 2, description: "A kite wants to fly.",
    pages: [{ page: "2", english: "A kite sat on a roof." }, { page: "4", english: "It had 1/2 a tail." }], // page 3 is only a picture
  });
  assert.equal(readStory([cover, "Hello\n2/2", back[0]]).description, "");
  assert.equal(readStory([cover.replace("Author:", "Original Publisher: Demo\nAuthor:"), "Hello\n2/2", back[0]]).title, "The Red Kite");
  assert.throws(() => readStory(["An invoice", "Total: 5"]), /does not look like a story/);
  assert.equal(linkFromFile("353006-fruit-cocktail (1).pdf"), "https://storyweaver.org.in/en/stories/353006-fruit-cocktail");
  assert.equal(linkFromFile("story.pdf"), "");
  assert.deepEqual(["https://storyweaver.org.in/en/stories/353006-fruit-cocktail?mode=read", "https://www.storyweaver.org.in/stories/353006", "https://storyweaver.org.in/"].map(storyNumber), ["353006", "353006", ""]);
});

test("the name of a worksheet", () => {
  const names = ["SW4-1700 Machines", " SW2- 1463 Tough Times ", "SW3 - 909 Colours", "*SW2-2086 Khuavang", "  *SW3-2067 The Plot", "Untitled 9999", "SWIM-5000", "SW4-882*  Old"];
  assert.equal(nextName(names, 2, false, "The Kite"), "SW2-1701 The Kite");
  assert.equal(nextName(names, 3, true, "The Kite"), "*SW3-2087 The Kite");
  assert.equal(nextName(["Untitled"], 1, false, "The Kite"), "SW1-1 The Kite");
});

test("which worksheets are about a story", () => {
  const about = (name: string) => isAbout(name, "Grandma's Kite");
  for (const name of ["Grandma's Kite", "SW2-1656 Grandma's Kite - Asha ", "*SW2-12* GRANDMA\u2019S KITE!", "SW3- 9Grandma's Kite Original Publisher: Demo"]) assert.ok(about(name), name);
  for (const name of ["SW2-1 Grandma's Kite Festival", "SW2-1 Kite", "SW2-1 "]) assert.ok(!about(name), name);
  assert.ok(isAbout("SW2-1 My family-Part - 2", "My family-Part - 2"));
  assert.ok(!isAbout("SW2-1 !!", "??"));
});

test("the layout of a worksheet", () => {
  const { words, requests } = layout(7, "=Title", "https://storyweaver.org.in/en/stories/1-a", [
    { page: "1", english: "=Title", google: "அ", chatgpt: "ஆ" }, { page: "2", english: "Two  words", google: "", chatgpt: "இ" }]);
  assert.equal(words, 3);
  const cells = (requests.find((r: any) => r.updateCells) as any).updateCells.rows.map((r: any) => r.values.map((v: any) => v.userEnteredValue && Object.values(v.userEnteredValue)[0]));
  assert.deepEqual(cells[2], ["Student Name", "Page #", "English Text", "Tamil Text", "Tamil Suggestion (Google)", "Tamil Suggestion (ChatGPT)", "Teacher Note (Name)"]);
  assert.deepEqual(cells[4], [undefined, "2", "Two  words", undefined, "", "இ", undefined, '=IF(TRIM(D5)="","",COUNTA(SPLIT(D5," "&CHAR(10))))']);
  assert.ok(JSON.stringify(requests).includes('{"stringValue":"=Title"}')); // a title is never a formula
});

test("translation worksheets", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const googleKey = JSON.stringify({ type: "service_account", client_email: "robot@demo.iam", project_id: "demo", private_key: privateKey });
  const secret = { GOOGLE_CLIENT_SECRET: "shh" };
  const asked: { address: string; init: any }[] = [];
  // What the services answer, by a piece of their address. A test can replace one.
  const usual: Record<string, () => Response> = {
    "oauth2.googleapis.com": () => Response.json({ access_token: "pass" }),
    "translateText": () => Response.json({ translations: [{ translatedText: "அ" }, { translatedText: "ஆ" }] }),
    "chat/completions": () => Response.json({ choices: [{ message: { content: JSON.stringify({ pages: [{ page: 1, tamil: "இ" }, { page: 2, tamil: "ஈ" }] }) } }] }),
    ":batchUpdate": () => Response.json({}),
    "sheets.googleapis.com": () => Response.json({ sheets: [{ properties: { sheetId: 7 } }] }),
    "drive/v3/files/": () => Response.json({ capabilities: { canAddChildren: true } }),
    "drive/v3/files?q=": () => Response.json({ files: [{ name: "SW4-41 Old" }, { name: "*SW1-90 Star" }] }),
    "drive/v3/files?": () => Response.json({ id: "sheet-1" }),
  };
  const pretend = async <T>(answers: Partial<typeof usual>, run: () => Promise<T>): Promise<T> => {
    const realFetch = globalThis.fetch;
    asked.length = 0;
    globalThis.fetch = (async (address: string, init: any) => {
      asked.push({ address, init });
      const piece = Object.keys(usual).find((p) => address.includes(p));
      assert.ok(piece, address);
      return (answers[piece] ?? usual[piece])();
    }) as any;
    try {
      return await run();
    } finally {
      globalThis.fetch = realFetch;
    }
  };
  const during = (method: string, path: string, data: unknown, answers: Partial<typeof usual> = {}, env = {}) =>
    pretend(answers, () => change(method, path, data, {}, { ...secret, ...env }));
  const refusal = () => Response.json({ error: { message: "no such thing" } }, { status: 404 });

  assert.equal((await call("/api/translation", { env: { LOCAL_ADMIN: undefined } })).status, 401);
  assert.equal((await during("POST", "translation/google", { texts: ["One"] })).status, 409); // not set up

  // Set up on the page. Everything is tried before it is saved.
  const setup = { google_key: googleKey, chatgpt_key: " azure-key\n", folder: "https://drive.google.com/drive/folders/folder-12345", chatgpt_address: "https://demo.openai.azure.com/openai/x", chatgpt_deployment: "gpt" };
  const saving = (changes: object, answers = {}, env = {}) => during("PUT", "translation", { ...setup, ...changes }, answers, env);
  const row = () => proxy.env.DB.prepare("SELECT * FROM translation_settings").first<any>();
  for (const [wrong, reason, answers] of [
    [{ google_key: "" }, /Choose the Google key file/], [{ google_key: "{}" }, /service account key/], [{ chatgpt_key: "" }, /Enter the Azure key/], [{ chatgpt_key: "a\nb" }, /not an Azure key/],
    [{ folder: "folder" }, /Folder link/], [{ chatgpt_deployment: "" }, /deployment name/],
    [{ chatgpt_address: "https://evil.example/.openai.azure.com" }, /Azure address/], [{ chatgpt_address: "http://demo.openai.azure.com" }, /Azure address/],
    [{}, /robot@demo.iam as Editor/, { "drive/v3/files/": () => Response.json({ capabilities: { canAddChildren: false } }) }],
    [{}, /ChatGPT refused: no such thing/, { "chat/completions": refusal }],
  ] as [object, RegExp, object?][]) assert.match((await saving(wrong, answers)).body.error, reason);
  assert.equal(await row(), null);
  assert.equal((await saving({})).status, 200);
  assert.ok(!/azure-key|PRIVATE/.test(JSON.stringify(await row())));
  const shown = await body("/api/translation");
  assert.deepEqual(shown.settings, { id: 1, google_email: "robot@demo.iam", folder_id: "folder-12345", chatgpt_address: "https://demo.openai.azure.com", chatgpt_deployment: "gpt", updated_at: shown.settings.updated_at, updated_by: "test" }); // no keys

  // Keys left empty stay as they are.
  const kept = { google_key: "", chatgpt_key: "", folder: "https://drive.google.com/drive/folders/folder-67890", chatgpt_deployment: "gpt-new" };
  const usedKey = () => asked.find(({ address }) => address.includes("chat/completions"))?.init.headers["api-key"];
  assert.equal((await saving(kept, { "chat/completions": refusal })).status, 502);
  assert.equal((await row()).chatgpt_deployment, "gpt"); // what worked is still there
  assert.equal((await saving(kept)).status, 200);
  assert.deepEqual([usedKey(), (await row()).chatgpt_deployment], ["azure-key", "gpt-new"]);
  // A saved key is never sent to another address.
  assert.match((await saving({ ...kept, chatgpt_address: "https://other.openai.azure.com" })).body.error, /goes with the new address/);
  assert.equal(asked.length, 0);
  // Replacing a key
  const before = await row();
  assert.equal((await saving({ ...kept, chatgpt_key: "bad-key" }, { "chat/completions": refusal })).status, 502);
  assert.deepEqual(await row(), before);
  assert.equal((await saving({ ...kept, chatgpt_key: "new-key" })).status, 200);
  await during("POST", "translation/chatgpt", { texts: ["The Kite", "It flew."] });
  assert.equal(usedKey(), "new-key");
  // After the client secret changes, both keys are needed again.
  assert.match((await saving(kept, {}, { GOOGLE_CLIENT_SECRET: "changed" })).body.error, /entered again/);
  assert.equal((await saving({ ...kept, google_key: googleKey, chatgpt_key: "new-key" }, {}, { GOOGLE_CLIENT_SECRET: "changed" })).status, 200);
  assert.equal((await saving({ ...kept, google_key: googleKey, chatgpt_key: "new-key" })).status, 200);
  assert.match((await during("POST", "translation/google", { texts: ["One"] }, {}, { GOOGLE_CLIENT_SECRET: "changed" })).body.error, /entered again/);

  const texts = ["The Kite", "It flew."];
  assert.deepEqual((await during("POST", "translation/google", { texts })).body, { tamil: ["அ", "ஆ"] });
  assert.equal(JSON.parse(asked.at(-1)!.init.body).mimeType, "text/plain");
  assert.deepEqual((await during("POST", "translation/chatgpt", { texts })).body, { tamil: ["இ", "ஈ"] });
  assert.equal(JSON.parse(asked[0].init.body).model, "gpt-new");
  // Pages that are missing or out of order must not end up beside the wrong English.
  for (const pages of [[{ page: 1, tamil: "இ" }], [{ page: 2, tamil: "ஈ" }, { page: 1, tamil: "இ" }], [{ page: 1, tamil: "இ" }, { page: 2, tamil: " " }]]) {
    const { status, body } = await during("POST", "translation/chatgpt", { texts }, { "chat/completions": () => Response.json({ choices: [{ message: { content: JSON.stringify({ pages }) } }] }) });
    assert.equal(status, 502);
    assert.match(body.error, /did not translate every page/);
  }
  assert.equal((await during("POST", "translation/chatgpt", { texts }, { "chat/completions": () => Response.json({ choices: [{ message: { content: "Sorry" } }] }) })).status, 502);
  // Another version of one page, with the rest of the story for context.
  const model = () => JSON.parse(asked.at(-1)!.init.body).model.split("/").at(-1);
  await during("POST", "translation/google", { texts });
  assert.equal(model(), "translation-llm");
  await during("POST", "translation/google", { texts, other: true });
  assert.equal(model(), "nmt");
  const answerWith = (...pages: object[]) => ({ "chat/completions": () => Response.json({ choices: [{ message: { content: JSON.stringify({ pages }) } }] }) });
  assert.deepEqual((await during("POST", "translation/chatgpt", { texts, tamil: ["", "ஈ"], only: [2] }, answerWith({ page: 2, tamil: "உ" }))).body, { tamil: ["உ"] });
  assert.deepEqual(JSON.parse(JSON.parse(asked[0].init.body).messages[1].content), { pages: [{ page: 1, english: "The Kite" }, { page: 2, english: "It flew.", tamil: "ஈ" }], translate: [2] });
  assert.equal((await during("POST", "translation/chatgpt", { texts, only: [2] }, answerWith({ page: 1, tamil: "இ" }))).status, 502); // the wrong page
  for (const wrong of [{ only: [] }, { only: [3] }, { only: [1, 1] }, { only: 1 }, { tamil: ["இ"] }, { tamil: [1, 2] }]) assert.equal((await during("POST", "translation/chatgpt", { texts, ...wrong })).status, 400);
  assert.equal((await during("POST", "translation/google", { texts: ["One", " "] })).status, 400);
  assert.equal((await during("POST", "translation/google", { texts: ["x".repeat(25_001)] })).status, 400);

  // Worksheets the story already has
  const look = async (query: string, answers = {}) => pretend(answers, () => call(`/api/translation/existing?${query}`, { env: secret }));
  const files = (...list: object[]) => ({ "drive/v3/files?q=": () => Response.json({ files: list }) });
  const old = { id: "a", name: "SW2-7 The Kite - Asha ", createdTime: "2025-01-01T00:00:00Z" };
  const response = await look(`title=${encodeURIComponent("The Kite")}&link=${encodeURIComponent("https://storyweaver.org.in/en/stories/77-kite")}`, files(old, { ...old, id: "b", createdTime: "2026-01-01T00:00:00Z" }));
  assert.deepEqual((await response.json() as any).worksheets.map((w: any) => [w.google_id, w.name]), [["b", "SW2-7 The Kite - Asha"], ["a", "SW2-7 The Kite - Asha"]]); // each once, newest first
  const searched = () => asked.filter(({ address }) => address.includes("?q=")).map(({ address }) => new URL(address).searchParams.get("q")!);
  assert.ok(searched()[0].endsWith("fullText contains '77'") && searched()[1].endsWith("name contains 'The Kite'") && searched()[0].includes("'folder-67890' in parents and trashed = false"));
  assert.deepEqual(await (await look(`title=${encodeURIComponent("Other' or '\\")}`, files(old))).json(), { worksheets: [] }); // a different title
  assert.ok(searched()[0].endsWith("name contains 'Other\\' or \\'\\\\'"));
  assert.equal((await look("title=x", { "drive/v3/files?q=": refusal })).status, 502);

  const story = { title: "The Kite", link: "https://storyweaver.org.in/en/stories/1-kite", level: 2, verified: false, pages: [{ page: "1", english: "The Kite", google: "அ", chatgpt: "" }] };
  assert.equal((await during("POST", "translation/worksheet", { ...story, link: "https://evil.example/" })).status, 400);
  assert.equal((await during("POST", "translation/worksheet", { ...story, pages: [{ page: "1" }] })).status, 400);
  assert.equal((await during("POST", "translation/worksheet", story, { ":batchUpdate": refusal })).status, 502);
  assert.deepEqual([asked.at(-1)!.init.method, asked.at(-1)!.init.body], ["PATCH", '{"trashed":true}']); // no half-made worksheet is left behind
  assert.deepEqual((await body("/api/translation")).worksheets, []);
  assert.deepEqual((await during("POST", "translation/worksheet", story)).body, { google_id: "sheet-1", name: "SW2-42 The Kite" });
  const request = JSON.parse(asked.find(({ address, init }) => address.includes("files?") && init.method === "POST")!.init.body);
  assert.deepEqual([request.name, request.parents], ["SW2-42 The Kite", ["folder-67890"]]);
  for (const wrong of [{ level: 0 }, { level: "2" }, { verified: undefined }]) assert.equal((await during("POST", "translation/worksheet", { ...story, ...wrong })).status, 400);
  const [made] = (await body("/api/translation")).worksheets;
  assert.deepEqual([made.google_id, made.title, made.words, made.created_by], ["sheet-1", "SW2-42 The Kite", 2, "test"]);
});
