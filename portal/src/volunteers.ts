/** Volunteer details: list, add, edit, delete and upload. Admins only; worker.ts checks that first. */

import { HttpError, readBody, readText, type Env } from "./http.ts";
import { allTeams, findTeam } from "./teams.ts";

const TEXT_FIELDS = { name: "Name", student_email: "Student email", parent_email: "Parent email" } as const;
type TextField = keyof typeof TEXT_FIELDS;
type Details = Record<TextField, string> & { team_id: string | null };
type Volunteer = Details & { id: string };

const MAX_ROWS = 2000;
const COLUMNS = "id, name, student_email, parent_email, team_id";
const BLANK: Details = { name: "", student_email: "", parent_email: "", team_id: null };

/** Same idea as name_key() in sync/parser.py, so details and hours find each other. */
const nameKey = (name: string) => name.toLowerCase();

/** The name and emails that were given, tidied. Throws if one is unusable. */
function readFields(given: any): Partial<Details> {
  const details: Partial<Details> = {};
  for (const [field, label] of Object.entries(TEXT_FIELDS) as [TextField, string][]) {
    if (given?.[field] === undefined) continue;
    const value = readText(given[field], label);
    if (field.endsWith("email") && value && !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(value)) throw new HttpError(`${label} is not one valid address`);
    details[field] = value;
  }
  return details;
}

/** Add or replace volunteers in one statement, so an upload saves completely or not at all. */
async function save(env: Env, volunteers: Volunteer[], who: string): Promise<void> {
  const rows = volunteers.map((v) => ({ ...v, name_key: nameKey(v.name) }));
  const fields = ["name", "name_key", "student_email", "parent_email", "team_id"];
  try {
    await env.DB.prepare(
      `INSERT INTO volunteers (id, ${fields.join(", ")}, updated_at, updated_by)
       SELECT value ->> 'id', ${fields.map((f) => `value ->> '${f}'`).join(", ")}, datetime('now'), ?
       FROM json_each(?) WHERE true
       ON CONFLICT (id) DO UPDATE SET ${[...fields, "updated_at", "updated_by"].map((f) => `${f} = excluded.${f}`).join(", ")}`,
    ).bind(who, JSON.stringify(rows)).run();
  } catch (error) {
    if (/UNIQUE constraint failed: volunteers\.name_key/.test(String(error))) throw new HttpError("Someone with that name is already listed", 409);
    if (/FOREIGN KEY constraint failed/.test(String(error))) throw new HttpError("Choose a team from the list");
    throw error;
  }
}

async function list(env: Env) {
  const { results } = await env.DB.prepare(
    `SELECT v.id, v.name, v.student_email, v.parent_email, v.team_id, coalesce(t.organization, '') AS organization, coalesce(t.name, '') AS team, sum(h.minutes) AS minutes
     FROM volunteers v LEFT JOIN team_list t ON t.id = v.team_id
       LEFT JOIN people p ON p.name_key = v.name_key LEFT JOIN hours h ON h.person_id = p.id
     GROUP BY v.id ORDER BY v.name_key`,
  ).all();
  return { volunteers: results };
}

async function put(env: Env, request: Request, who: string, id: string | null) {
  const given = await readBody(request);
  const details = readFields(given);
  if (given?.team_id !== undefined) details.team_id = given.team_id === null ? null : readText(given.team_id, "Team") || null;
  const old = id === null ? null : await env.DB.prepare(`SELECT ${COLUMNS} FROM volunteers WHERE id = ?`).bind(id).first<Volunteer>();
  if (id !== null && !old) throw new HttpError("That volunteer is no longer listed", 404);
  const volunteer = { ...BLANK, ...old, ...details, id: id ?? crypto.randomUUID() };
  if (!volunteer.name) throw new HttpError("A name is needed");
  await save(env, [volunteer], who);
  return { id: volunteer.id };
}

/**
 * Match uploaded rows to volunteers by name. Teams are given by name and must be
 * on the portal's list. Blank cells keep what is stored, and nobody is deleted for
 * being absent. Nothing is saved unless apply is true and every row is usable.
 */
async function upload(env: Env, request: Request, who: string) {
  const { rows, apply } = await readBody(request);
  if (!Array.isArray(rows) || !rows.length) throw new HttpError("The file has no volunteers");
  if (rows.length > MAX_ROWS) throw new HttpError(`Upload at most ${MAX_ROWS} volunteers at a time`);

  const teams = await allTeams(env);
  const teamNames = new Map(teams.map((t) => [t.id, `${t.organization} / ${t.name}`]));
  const teamName = (id: string | null) => (id && teamNames.get(id)) || "blank";
  const everyone = (await env.DB.prepare(`SELECT ${COLUMNS} FROM volunteers`).all<Volunteer>()).results;
  const stored = new Map(everyone.map((v) => [nameKey(v.name), v]));
  const seen = new Map<string, number>();
  const added: string[] = [];
  const changed: { name: string; changes: string[] }[] = [];
  const problems: { row: number; message: string }[] = [];
  const toSave: Volunteer[] = [];
  let unchanged = 0;
  for (const [index, input] of rows.entries()) {
    const row = Number.isInteger(input?.row) ? input.row : index + 2;
    try {
      const details = readFields(input);
      if (!details.name) throw new HttpError("Name is missing");
      const key = nameKey(details.name);
      if (seen.has(key)) throw new HttpError(`${details.name} is also on row ${seen.get(key)}`);
      seen.set(key, row);
      const organization = readText(input.organization ?? "", "Organization");
      const team = readText(input.team ?? "", "Team");
      if (organization || team) details.team_id = findTeam(teams, organization, team).id;
      const given = Object.fromEntries(Object.entries(details).filter(([, value]) => value !== "")) as Partial<Details>;
      const old = stored.get(key);
      const volunteer = { ...BLANK, id: crypto.randomUUID(), ...old, ...given } as Volunteer;
      if (!old) {
        added.push(volunteer.name);
        toSave.push(volunteer);
        continue;
      }
      const changes = (Object.entries(TEXT_FIELDS) as [TextField, string][])
        .filter(([field]) => old[field] !== volunteer[field])
        .map(([field, label]) => `${label}: ${old[field] || "blank"} → ${volunteer[field]}`);
      if (old.team_id !== volunteer.team_id) changes.push(`Team: ${teamName(old.team_id)} → ${teamName(volunteer.team_id)}`);
      if (changes.length) {
        changed.push({ name: volunteer.name, changes });
        toSave.push(volunteer);
      } else unchanged++;
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      problems.push({ row, message: error.message });
    }
  }
  const saved = apply === true && !problems.length;
  if (saved && toSave.length) await save(env, toSave, who);
  const absent = [...stored.keys()].filter((key) => !seen.has(key)).length;
  return { saved, added, changed, unchanged, absent, problems };
}

export async function volunteers(env: Env, request: Request, id: string | null, who: string): Promise<unknown> {
  const { method } = request;
  if (!id && method === "GET") return list(env);
  if (!id && method === "POST") return put(env, request, who, null);
  if (id === "upload" && method === "POST") return upload(env, request, who);
  if (id && method === "PUT") return put(env, request, who, id);
  if (id && method === "DELETE") {
    const { meta } = await env.DB.prepare("DELETE FROM volunteers WHERE id = ?").bind(id).run();
    if (!meta.changes) throw new HttpError("That volunteer is no longer listed", 404);
    return {};
  }
  throw new HttpError("Not allowed", 405);
}
