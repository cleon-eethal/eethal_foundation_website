/** API behind /portal/. Every other address is a static Hugo page. */

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** Set only by dev.sh. Never set this on a deployed site. */
  LOCAL_ADMIN?: string;
}

const PAGE_SIZE = 200;

/**
 * Who is asking, or null. There is no login yet, so only the local dev server
 * is allowed; a deployed copy refuses everyone. Cloudflare Access goes here.
 */
function admin(request: Request, env: Env): string | null {
  const { hostname } = new URL(request.url);
  return env.LOCAL_ADMIN && (hostname === "localhost" || hostname === "127.0.0.1") ? env.LOCAL_ADMIN : null;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

class BadRequest extends Error {}

const FROM = `FROM effective_hours h
  JOIN people p ON p.id = h.person_id
  JOIN teams t ON t.id = h.team_id`;

function filters(params: URLSearchParams): { where: string; values: string[] } {
  const clauses: string[] = [];
  const values: string[] = [];
  const add = (name: string, clause: string) => {
    const value = params.get(name)?.trim();
    if (!value) return;
    if ((name === "from" || name === "to") && !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new BadRequest("Dates must be YYYY-MM-DD");
    clauses.push(clause);
    values.push(value);
  };
  add("from", "h.service_date >= ?");
  add("to", "h.service_date <= ?");
  add("team", "h.team_id = ?");
  add("activity", "t.activity = ?");
  add("person", "h.person_id = ?");
  add("q", "instr(lower(p.name), lower(?)) > 0");
  return { where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", values };
}

async function options(env: Env) {
  const [teams, runs] = await env.DB.batch([
    env.DB.prepare("SELECT id, organization, name, activity FROM teams ORDER BY organization, name"),
    env.DB.prepare("SELECT created_at FROM import_runs ORDER BY created_at DESC LIMIT 1"),
  ]);
  return { teams: teams.results, lastSync: (runs.results[0] as { created_at: string } | undefined)?.created_at ?? null };
}

async function report(env: Env, params: URLSearchParams) {
  const { where, values } = filters(params);
  const sums = "count(*) AS entries, sum(h.minutes) AS minutes, min(h.service_date) AS first, max(h.service_date) AS last";
  const [totals, people, teams] = await env.DB.batch([
    env.DB.prepare(`SELECT ${sums}, count(DISTINCT h.person_id) AS people, count(DISTINCT h.team_id) AS teams ${FROM} ${where}`).bind(...values),
    env.DB.prepare(`SELECT p.id, p.name, group_concat(DISTINCT t.name) AS teams, ${sums} ${FROM} ${where} GROUP BY p.id ORDER BY minutes DESC, p.name`).bind(...values),
    env.DB.prepare(`SELECT t.id, t.organization, t.name, t.activity, count(DISTINCT h.person_id) AS people, ${sums} ${FROM} ${where} GROUP BY t.id ORDER BY t.organization, t.name`).bind(...values),
  ]);
  return { totals: totals.results[0], people: people.results, teams: teams.results };
}

async function entries(env: Env, params: URLSearchParams) {
  const { where, values } = filters(params);
  const page = Number(params.get("page") ?? 0);
  if (!Number.isInteger(page) || page < 0) throw new BadRequest("Bad page number");
  const { results } = await env.DB.prepare(
    `SELECT h.id, h.origin, h.service_date AS date, h.person_id, p.name, t.organization, t.name AS team, t.activity,
       h.minutes, h.corrected, h.needs_review, i.source, i.tab, i.cell
     ${FROM} LEFT JOIN imported_hours i ON i.row_key = h.id
     ${where} ORDER BY h.service_date DESC, p.name, h.id LIMIT ? OFFSET ?`,
  ).bind(...values, PAGE_SIZE + 1, page * PAGE_SIZE).all();
  return { entries: results.slice(0, PAGE_SIZE), more: results.length > PAGE_SIZE };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    if (!admin(request, env)) return json({ error: "Not signed in" }, 403);
    if (request.method !== "GET") return json({ error: "Not allowed" }, 405);
    try {
      switch (url.pathname) {
        case "/api/options": return json(await options(env));
        case "/api/report": return json(await report(env, url.searchParams));
        case "/api/entries": return json(await entries(env, url.searchParams));
        default: return json({ error: "Not found" }, 404);
      }
    } catch (error) {
      if (error instanceof BadRequest) return json({ error: error.message }, 400);
      console.error(error);
      return json({ error: "Something went wrong" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
