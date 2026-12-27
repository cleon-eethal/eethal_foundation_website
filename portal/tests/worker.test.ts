import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { getPlatformProxy } from "wrangler";
import { periodDates } from "../../assets/js/portal/periods.ts";
import { nextSort, sortRows } from "../../assets/js/portal/sort.ts";
import { parseCsv, toCsv, toRows } from "../../assets/js/portal/spreadsheet.ts";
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
    INSERT INTO teams VALUES ('t1','o1','One','ONE','Translation'), ('t2','o2','Two','TWO','Spoken English');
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
  assert.equal((await call("/api/report", { env: { LOCAL_ADMIN: undefined } })).status, 403);
  assert.equal((await call("/api/report", { host: "eethal-site-trial.example.workers.dev" })).status, 403);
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
  assert.equal((await call("/api/issues", { env: { LOCAL_ADMIN: undefined } })).status, 403);
});

const change = async (method: string, path: string, data: unknown, headers: Record<string, string> = {}, env = {}) => {
  const response = await worker.fetch(new Request(`http://localhost:8787/api/${path.startsWith("/") || !path ? "volunteers" : ""}${path}`, {
    method, body: JSON.stringify(data), headers: { Origin: "http://localhost:8787", "Content-Type": "application/json", ...headers },
  }), { ...proxy.env, LOCAL_ADMIN: "test", ...env } as any);
  return { status: response.status, body: await response.json() as any };
};
const listed = async () => (await body("/api/volunteers")).volunteers;

test("only a signed-in admin, on the portal itself, can see or change volunteer info", async () => {
  assert.equal((await call("/api/volunteers", { env: { LOCAL_ADMIN: undefined } })).status, 403);
  assert.equal((await call("/api/volunteers", { host: "eethal-site-trial.example.workers.dev" })).status, 403);
  const someone = { name: "Mallory Demo" };
  assert.equal((await change("POST", "", someone, {}, { LOCAL_ADMIN: undefined })).status, 403);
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
  const { rows, ignored } = toRows(parseCsv('\ufeffStudent Name,Student’s Email,Shirt,Certificate\r\n"Demo, ""Asha""\nA",a@example.com,M,TRUE\r\n,,,FALSE\r\nRavi Demo,,,no\r\n'));
  assert.deepEqual(rows, [{ row: 2, name: 'Demo, "Asha"\nA', student_email: "a@example.com" }, { row: 4, name: "Ravi Demo" }]);
  assert.deepEqual(ignored, ["Shirt", "Certificate"]);
  assert.throws(() => toRows([["Email"], ["x"]]), /Student Name/);
  assert.throws(() => toRows([["Name", "Student Name"]]), /Two columns/);
  const volunteer = { name: 'அமுதா, "A"', student_email: "a@example.com", parent_email: "p@example.com", organization: "NORTH", team: "One" };
  assert.deepEqual(toRows(parseCsv(toCsv([volunteer]))).rows, [{ row: 2, ...volunteer }]);
});

test("manage organizations and teams", async () => {
  const all = async () => body("/api/teams");
  const ok = async (method: string, path: string, data: unknown = {}) => assert.equal((await change(method, path, data)).status, 200, `${method} ${path}`);
  const refused = async (status: number, method: string, path: string, data: unknown = {}) => assert.equal((await change(method, path, data)).status, status, `${method} ${path}`);
  assert.equal((await call("/api/teams", { env: { LOCAL_ADMIN: undefined } })).status, 403);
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
