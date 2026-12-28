/** The list of valid organizations and teams. Hours and volunteers can only use teams on it. */

import { HttpError, readBody, readEmails, readText, type Env } from "./http.ts";

export interface Team { id: string; name: string; name_key: string; activity: string; organization_id: string; organization: string; organization_key: string }

/** The same as org_key() and team_key() in sync/parser.py. "Style 1" and "STYLE - 1" are one team. */
export const organizationKey = (name: string) => name.replace(/\s+/g, " ").trim().toUpperCase();
export const teamKey = (name: string) => name.toUpperCase().replace(/[\s\-]+/g, "");

export const allTeams = async (env: Env) => (await env.DB.prepare("SELECT * FROM team_list ORDER BY organization, name").all<Team>()).results;

/** Find a team by the names typed in a spreadsheet. Throws, saying what is valid, if there is no such team. */
export function findTeam(teams: Team[], organization: string, team: string): Team {
  const own = organization ? teams.filter((t) => t.organization_key === organizationKey(organization)) : teams;
  if (!own.length) throw new HttpError(organization ? `“${organization}” is not an organization with teams in the portal` : "There are no teams in the portal yet");
  if (!team) throw new HttpError(`Team is missing. Teams in ${own[0].organization}: ${own.map((t) => t.name).join(", ")}`);
  const found = own.filter((t) => t.name_key === teamKey(team));
  if (found.length > 1) throw new HttpError(`Several organizations have a team called “${team}”. Give the organization too`);
  if (!found.length) throw new HttpError(organization ? `“${team}” is not a team in ${own[0].organization}. Its teams: ${own.map((t) => t.name).join(", ")}` : `“${team}” is not a team in the portal`);
  return found[0];
}

async function list(env: Env) {
  const [organizations, teams] = await env.DB.batch([
    env.DB.prepare("SELECT id, name FROM organizations ORDER BY name"),
    env.DB.prepare(`SELECT id, organization_id, organization, name, activity, (SELECT cc_emails FROM teams WHERE teams.id = t.id) AS cc_emails,
        (SELECT count(*) FROM volunteers v WHERE v.team_id = t.id) AS volunteers,
        (SELECT count(*) FROM hours h WHERE h.team_id = t.id) AS entries
      FROM team_list t ORDER BY organization, name`),
  ]);
  return { organizations: organizations.results, teams: teams.results };
}

function required(value: unknown, label: string): string {
  const text = readText(value, label);
  if (!text) throw new HttpError(`${label} is needed`);
  return text;
}

/** Run one change, turning database rules into messages an admin can act on. */
export async function run(statement: D1PreparedStatement, inUse: string, duplicate = "That name is already on the list"): Promise<void> {
  try {
    const { meta } = await statement.run();
    if (!meta.changes) throw new HttpError("That is no longer on the list", 404);
  } catch (error) {
    if (/(UNIQUE|PRIMARY KEY) constraint failed/.test(String(error))) throw new HttpError(duplicate, 409);
    if (/FOREIGN KEY constraint failed/.test(String(error))) throw new HttpError(inUse, 409);
    throw error;
  }
}

export async function organizations(env: Env, request: Request, id: string | null): Promise<unknown> {
  const { method } = request;
  if (id && method === "DELETE") {
    await run(env.DB.prepare("DELETE FROM organizations WHERE id = ?").bind(id), "This organization still has teams. Move or delete them first");
    return {};
  }
  if (method !== (id ? "PUT" : "POST")) throw new HttpError("Not allowed", 405);
  const name = required((await readBody(request))?.name, "Organization name");
  const key = organizationKey(name);
  await run(id ? env.DB.prepare("UPDATE organizations SET name = ?, name_key = ? WHERE id = ?").bind(name, key, id)
    : env.DB.prepare("INSERT INTO organizations (name, name_key, id) VALUES (?, ?, ?)").bind(name, key, crypto.randomUUID()), "");
  return {};
}

const MAX_ROWS = 500;

/**
 * Set who is copied on each team's emails, from a spreadsheet. Teams must already
 * be on the list. Blank cells and teams not in the file are left as they are.
 * Nothing is saved unless apply is true and every row is usable.
 */
async function uploadContacts(env: Env, request: Request) {
  const { rows, apply } = await readBody(request);
  if (!Array.isArray(rows) || !rows.length) throw new HttpError("The file has no teams");
  if (rows.length > MAX_ROWS) throw new HttpError(`Upload at most ${MAX_ROWS} teams at a time`);
  const teams = await allTeams(env);
  const stored = new Map((await env.DB.prepare("SELECT id, cc_emails FROM teams").all<{ id: string; cc_emails: string }>()).results.map((t) => [t.id, t.cc_emails]));
  const seen = new Map<string, number>();
  const changed: { name: string; changes: string[] }[] = [];
  const problems: { row: number; message: string }[] = [];
  const toSave: { id: string; cc_emails: string }[] = [];
  let unchanged = 0;
  for (const [index, input] of rows.entries()) {
    const row = Number.isInteger(input?.row) ? input.row : index + 2;
    try {
      const team = findTeam(teams, readText(input?.organization ?? "", "Organization"), readText(input?.team ?? "", "Team"));
      if (seen.has(team.id)) throw new HttpError(`${team.name} is also on row ${seen.get(team.id)}`);
      seen.set(team.id, row);
      const emails = readEmails(`${readText(input.class_teachers ?? "", "Class teachers", 1000)} ${readText(input.cc_emails ?? "", "Emails to copy", 1000)}`, "Emails to copy");
      const old = stored.get(team.id) ?? "";
      if (!emails || emails === old) {
        unchanged++;
        continue;
      }
      changed.push({ name: `${team.organization} / ${team.name}`, changes: [`${old || "blank"} → ${emails}`] });
      toSave.push({ id: team.id, cc_emails: emails });
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      problems.push({ row, message: error.message });
    }
  }
  const saved = apply === true && !problems.length;
  if (saved && toSave.length) {
    await env.DB.prepare(`UPDATE teams SET cc_emails = (SELECT value ->> 'cc_emails' FROM json_each(?1) WHERE value ->> 'id' = teams.id)
      WHERE id IN (SELECT value ->> 'id' FROM json_each(?1))`).bind(JSON.stringify(toSave)).run();
  }
  return { saved, added: [], changed, unchanged, absent: teams.length - seen.size, problems };
}

export async function teams(env: Env, request: Request, id: string | null): Promise<unknown> {
  const { method } = request;
  if (!id && method === "GET") return list(env);
  if (id === "upload" && method === "POST") return uploadContacts(env, request);
  if (id && method === "DELETE") {
    await run(env.DB.prepare("DELETE FROM teams WHERE id = ?").bind(id), "This team still has volunteers or hours, so it cannot be deleted");
    return {};
  }
  if (method !== (id ? "PUT" : "POST")) throw new HttpError("Not allowed", 405);
  const body = await readBody(request);
  const name = required(body?.name, "Team name");
  const key = teamKey(name);
  if (!key) throw new HttpError("Team name needs letters or numbers");
  const values = [required(body.organization_id, "Organization"), name, key, required(body.activity, "Activity"),
    body.cc_emails === undefined ? null : readEmails(body.cc_emails, "Emails to copy"), id ?? crypto.randomUUID()];
  await run(env.DB.prepare(id ? "UPDATE teams SET organization_id = ?, name = ?, name_key = ?, activity = ?, cc_emails = coalesce(?, cc_emails) WHERE id = ?"
    : "INSERT INTO teams (organization_id, name, name_key, activity, cc_emails, id) VALUES (?, ?, ?, ?, coalesce(?, ''), ?)").bind(...values), "Choose an organization from the list");
  return {};
}
