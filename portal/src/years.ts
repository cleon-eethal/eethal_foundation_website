/** The Google Drive folder for each year, which the sync reads, and the logs it found there. */

import { HttpError, readBody, readText, type Env } from "./http.ts";
import { run } from "./teams.ts";

async function list(env: Env) {
  const [years, logs] = await env.DB.batch([
    env.DB.prepare("SELECT year, folder_id, active FROM years ORDER BY year DESC"),
    env.DB.prepare(`SELECT l.google_id, l.year, l.name, l.status, l.note, count(h.row_key) AS entries, sum(h.minutes) AS minutes
      FROM logs l LEFT JOIN hours h ON h.source = l.source GROUP BY l.google_id ORDER BY l.status = 'skipped', l.name`),
  ]);
  return { years: years.results, logs: logs.results };
}

/** Accepts a folder's address, such as https://drive.google.com/drive/folders/ID?usp=sharing. */
export function folderId(value: unknown): string {
  const address = readText(value, "Folder link");
  const id = /^https:\/\/drive\.google\.com\/(?:[^?#]*\/)?folders\/([\w-]{10,})(?:[/?#]|$)/.exec(address)?.[1];
  if (!id) throw new HttpError("Folder link should look like https://drive.google.com/drive/folders/…");
  return id;
}

export async function years(env: Env, request: Request, id: string | null): Promise<unknown> {
  const { method } = request;
  if (!id && method === "GET") return list(env);
  if (id && method === "DELETE") {
    await run(env.DB.prepare("DELETE FROM years WHERE year = ?").bind(Number(id)), "");
    return {};
  }
  if (method !== (id ? "PUT" : "POST")) throw new HttpError("Not allowed", 405);
  const body = await readBody(request);
  const year = id ? Number(id) : body?.year;
  if (!Number.isInteger(year) || year < 2010 || year > 2100) throw new HttpError("Year must be a number such as 2026");
  if (typeof body?.active !== "boolean") throw new HttpError("Say whether to sync this year");
  const values = [folderId(body.folder), Number(body.active), year];
  await run(env.DB.prepare(id ? "UPDATE years SET folder_id = ?, active = ? WHERE year = ?"
    : "INSERT INTO years (folder_id, active, year) VALUES (?, ?, ?)").bind(...values), "", "That year or folder is already on the list");
  return {};
}
