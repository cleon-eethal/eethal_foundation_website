/** The Google accounts that may sign in as admins. */

import { HttpError, readBody, readEmail, type Env } from "./http.ts";
import { run } from "./teams.ts";

export async function admins(env: Env, request: Request, id: string | null, who: string): Promise<unknown> {
  const { method } = request;
  if (!id && method === "GET") {
    return { admins: (await env.DB.prepare("SELECT id, email, added_at, added_by FROM admins ORDER BY email").all()).results };
  }
  if (!id && method === "POST") {
    const email = readEmail((await readBody(request))?.email, "Email").toLowerCase();
    if (!email) throw new HttpError("Email is needed");
    await run(env.DB.prepare("INSERT INTO admins (id, email, added_at, added_by) VALUES (?, ?, datetime('now'), ?)").bind(crypto.randomUUID(), email, who),
      "", "That address is already an admin");
    return {};
  }
  if (id && method === "DELETE") {
    const admin = await env.DB.prepare("SELECT email FROM admins WHERE id = ?").bind(id).first<{ email: string }>();
    if (!admin) throw new HttpError("That is no longer on the list", 404);
    // Counted in the same statement, so two people cannot remove each other at once.
    const [removed] = await env.DB.batch([
      env.DB.prepare("DELETE FROM admins WHERE id = ? AND (SELECT count(*) FROM admins) > 1").bind(id),
      env.DB.prepare("DELETE FROM sessions WHERE email = ? AND email NOT IN (SELECT email FROM admins)").bind(admin.email),
    ]);
    if (!removed.meta.changes) throw new HttpError("This is the only admin. Add another one first", 409);
    return {};
  }
  throw new HttpError("Not allowed", 405);
}
