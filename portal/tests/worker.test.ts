import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { getPlatformProxy } from "wrangler";
import worker from "../src/worker.ts";

const here = import.meta.dirname;
const store = mkdtempSync(join(tmpdir(), "eethal-worker-"));
let proxy: any;

before(async () => {
  proxy = await getPlatformProxy({ configPath: join(here, "../wrangler.jsonc"), persist: { path: store } });
  const schema = readFileSync(join(here, "../migrations/0001_init.sql"), "utf8").replace(/^\s*--.*$/gm, "");
  const seed = `
    INSERT INTO teams VALUES ('t1','NORTH','One','Translation','NORTH','ONE'), ('t2','SOUTH','Two','Spoken English','SOUTH','TWO');
    INSERT INTO people (id, name) VALUES ('p1','Asha Demo'), ('p2','Ravi 100% Demo');
    INSERT INTO import_runs VALUES ('r1','2025-02-01 00:00:00','[]',3,0,0,0);
    INSERT INTO imported_hours VALUES
      ('k1','LOG','One','B3','Asha Demo','p1','t1','2025-01-05',60,NULL,'r1'),
      ('k2','LOG','One','B4','Asha Demo','p1','t1','2025-01-12',60,NULL,'r1'),
      ('k3','LOG','Two','C3','Ravi 100% Demo','p2','t2','2025-01-12',45,NULL,'r1'),
      ('k4','LOG','Two','C4','Ravi 100% Demo','p2','t2','2025-01-19',45,'2025-02-01','r1');
    INSERT INTO hour_corrections (row_key, minutes, original_minutes, reason, updated_by) VALUES ('k2',30,60,'left early','admin');
    INSERT INTO manual_hours (id, person_id, team_id, service_date, minutes, reason, updated_by) VALUES ('m1','p2','t2','2025-02-02',15,'event','admin')`;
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
  assert.equal((await call("/api/report", { method: "POST" })).status, 405);
});

test("totals use corrections and manual hours, and skip removed rows", async () => {
  const { totals, people, teams } = await body("/api/report");
  assert.deepEqual([totals.minutes, totals.entries, totals.people, totals.teams], [150, 4, 2, 2]);
  assert.deepEqual(people.map((p: any) => [p.name, p.minutes]), [["Asha Demo", 90], ["Ravi 100% Demo", 60]]);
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
  assert.deepEqual(entries.map((e: any) => [e.date, e.minutes, e.corrected, e.cell]), [["2025-01-12", 30, 1, "B4"], ["2025-01-05", 60, 0, "B3"]]);
  assert.equal((await call("/api/entries?page=-1")).status, 400);
});
