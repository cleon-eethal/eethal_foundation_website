/** API behind /portal/, for signed-in admins. Hours are read-only; everything under Manage can be edited. Every other address is a static Hugo page. */

import { admins } from "./admins.ts";
import { admin, auth } from "./auth.ts";
import { designs } from "./designs.ts";
import { HttpError, isLocal, type Env } from "./http.ts";
import { MAIL_TYPE, mail } from "./mail.ts";
import { organizations, teams } from "./teams.ts";
import { translation } from "./translation.ts";
import { years } from "./years.ts";
import { volunteers } from "./volunteers.ts";

const PAGE_SIZE = 200;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

const FROM = `FROM hours h
  JOIN people p ON p.id = h.person_id
  LEFT JOIN team_list t ON t.id = h.team_id`;

const HOUR_FILTERS = {
  from: "h.service_date >= ?",
  to: "h.service_date <= ?",
  team: "h.team_id = ?",
  activity: "t.activity = ?",
  person: "h.person_id = ?",
  q: "instr(lower(p.name), lower(?)) > 0",
};
// Some issues, such as a misspelled name, are not about one date.
const ISSUE_FILTERS = {
  from: "(i.service_date IS NULL OR i.service_date >= ?)",
  to: "(i.service_date IS NULL OR i.service_date <= ?)",
  team: "i.team_id = ?",
  activity: "t.activity = ?",
  q: "instr(lower(i.message), lower(?)) > 0",
};

function filters(params: URLSearchParams, allowed: Record<string, string> = HOUR_FILTERS): { where: string; values: string[] } {
  const clauses: string[] = [];
  const values: string[] = [];
  for (const [name, clause] of Object.entries(allowed)) {
    const value = params.get(name)?.trim();
    if (!value) continue;
    if ((name === "from" || name === "to") && !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new HttpError("Dates must be YYYY-MM-DD");
    clauses.push(clause);
    values.push(value);
  }
  return { where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", values };
}

async function options(env: Env, request: Request, user: string) {
  const [teams, runs] = await env.DB.batch([
    env.DB.prepare("SELECT id, organization, name, activity FROM team_list ORDER BY organization, name"),
    env.DB.prepare("SELECT created_at FROM sync_runs ORDER BY created_at DESC LIMIT 1"),
  ]);
  return { teams: teams.results, lastSync: (runs.results[0] as { created_at: string } | undefined)?.created_at ?? null,
    user, development: isLocal(new URL(request.url)), canSignOut: user !== env.LOCAL_ADMIN };
}

async function report(env: Env, params: URLSearchParams) {
  const { where, values } = filters(params);
  const sums = "count(*) AS entries, sum(h.minutes) AS minutes, min(h.service_date) AS first, max(h.service_date) AS last";
  const [totals, people, teams] = await env.DB.batch([
    env.DB.prepare(`SELECT ${sums}, count(DISTINCT h.person_id) AS people, count(DISTINCT h.team_id) AS teams ${FROM} ${where}`).bind(...values),
    env.DB.prepare(`SELECT p.id, p.name, coalesce(group_concat(DISTINCT t.name), '') AS teams, ${sums} ${FROM} ${where} GROUP BY p.id ORDER BY p.name_key`).bind(...values),
    env.DB.prepare(`SELECT t.id, t.organization, t.name, t.activity, count(DISTINCT h.person_id) AS people, ${sums} ${FROM} ${where} GROUP BY h.team_id ORDER BY t.organization, t.name`).bind(...values),
  ]);
  return { totals: totals.results[0], people: people.results, teams: teams.results };
}

/** Minutes by month or day, volunteer and team. The page adds these up in different ways for each chart. */
async function charts(env: Env, params: URLSearchParams) {
  const { where, values } = filters(params);
  const length = params.get("by") === "day" ? 10 : 7; // YYYY-MM-DD or YYYY-MM
  const { results } = await env.DB.prepare(
    `SELECT substr(h.service_date, 1, ${length}) AS period, h.person_id, h.team_id, sum(h.minutes) AS minutes ${FROM} ${where} GROUP BY 1, 2, 3 ORDER BY 1`,
  ).bind(...values).all();
  return { rows: results };
}

/** Everything one volunteer did in a period, oldest first, for their report and certificates. */
async function person(env: Env, params: URLSearchParams) {
  const id = params.get("person") ?? "";
  const name = await env.DB.prepare("SELECT name FROM people WHERE id = ?").bind(id).first<string>("name");
  if (!name) throw new HttpError("That volunteer has no hours", 404);
  const { from, to, person } = HOUR_FILTERS;
  const { where, values } = filters(params, { from, to, person });
  const { results } = await env.DB.prepare(
    `SELECT h.service_date AS date, t.organization, t.name AS team, t.activity, h.minutes ${FROM} ${where} ORDER BY h.service_date, t.organization, t.name, h.row_key`,
  ).bind(...values).all();
  return { name, entries: results };
}

const ENTRY_SORTS: Record<string, string[]> = {
  date: ["h.service_date"],
  name: ["p.name_key"],
  team: ["t.organization", "t.name"],
  activity: ["t.activity"],
  minutes: ["h.minutes"],
  source: ["h.source", "h.tab"],
};

async function entries(env: Env, params: URLSearchParams) {
  const { where, values } = filters(params);
  const page = Number(params.get("page") ?? 0);
  if (!Number.isInteger(page) || page < 0) throw new HttpError("Bad page number");
  const sort = params.get("sort") ?? "date";
  if (!Object.hasOwn(ENTRY_SORTS, sort)) throw new HttpError("Cannot sort by that");
  const order = params.get("order") === "asc" ? "ASC" : "DESC";
  const orderBy = ENTRY_SORTS[sort].map((column) => `${column} ${order} NULLS LAST`).join(", ");
  const { results } = await env.DB.prepare(
    `SELECT h.service_date AS date, h.person_id, p.name, t.organization, t.name AS team, t.activity,
       h.minutes, h.source, h.tab, h.cell
     ${FROM} ${where} ORDER BY ${orderBy}, h.service_date DESC, p.name_key, h.row_key LIMIT ? OFFSET ?`,
  ).bind(...values, PAGE_SIZE + 1, page * PAGE_SIZE).all();
  return { entries: results.slice(0, PAGE_SIZE), more: results.length > PAGE_SIZE };
}

async function issues(env: Env, params: URLSearchParams) {
  const { where, values } = filters(params, ISSUE_FILTERS);
  const { results } = await env.DB.prepare(
    `SELECT i.kind, i.message, i.source, i.tab, i.cell, (SELECT google_id FROM logs WHERE source = i.source LIMIT 1) AS google_id
     FROM issues i LEFT JOIN team_list t ON t.id = i.team_id ${where} ORDER BY i.source, i.id`,
  ).bind(...values).all();
  return { issues: results };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const signingIn = url.pathname.startsWith("/auth/");
    if (!signingIn && !url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      // Another website open in the same browser must not be able to send changes.
      if (request.method !== "GET" && (request.headers.get("Origin") !== url.origin || !["application/json", MAIL_TYPE].includes(request.headers.get("Content-Type") ?? ""))) {
        return json({ error: "Not allowed" }, 403);
      }
      if (signingIn) return await auth(request, env);
      const who = await admin(request, env);
      if (!who) return json({ error: "You are signed out. Reload the page to sign in" }, 401);
      const [, kind, id = null] = /^\/api\/(volunteers|teams|organizations|years|admins|mail|translation)(?:\/([\w-]+))?$/.exec(url.pathname) ?? [];
      if (kind === "volunteers") return json(await volunteers(env, request, id, who));
      if (kind === "mail") return json(await mail(env, request, id, who));
      if (kind === "translation") return json(await translation(env, request, id, who));
      if (kind === "admins") return json(await admins(env, request, id, who));
      if (kind === "teams") return json(await teams(env, request, id));
      if (kind === "years") return json(await years(env, request, id));
      if (kind === "organizations") return json(await organizations(env, request, id));
      if (url.pathname === "/api/designs") return json(await designs(env, request, who));
      if (request.method !== "GET") return json({ error: "Not allowed" }, 405);
      switch (url.pathname) {
        case "/api/options": return json(await options(env, request, who));
        case "/api/report": return json(await report(env, url.searchParams));
        case "/api/charts": return json(await charts(env, url.searchParams));
        case "/api/person": return json(await person(env, url.searchParams));
        case "/api/entries": return json(await entries(env, url.searchParams));
        case "/api/issues": return json(await issues(env, url.searchParams));
        default: return json({ error: "Not found" }, 404);
      }
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      console.error(error);
      return json({ error: "Something went wrong" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
