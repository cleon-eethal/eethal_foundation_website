/** Blank certificates: one for each activity, and one (with no activity) for everything else. */

import { HttpError, readBody, readText, type Env } from "./http.ts";

const MAX_IMAGE = 1_800_000; // the database holds at most 2 MB in a row
const activityKey = (activity: unknown) => readText(activity ?? "", "Activity").toLowerCase();

/** Asking with image=1 gives the image for an activity; otherwise lists what there is. */
export async function designs(env: Env, request: Request, who: string): Promise<unknown> {
  const { searchParams } = new URL(request.url);
  if (request.method === "GET" && !searchParams.has("image")) {
    const { results } = await env.DB.prepare("SELECT activity_key, updated_at, updated_by FROM certificate_designs ORDER BY activity_key").all();
    return { designs: results };
  }
  if (request.method === "GET") {
    const image = await env.DB.prepare("SELECT image FROM certificate_designs WHERE activity_key = ?").bind(activityKey(searchParams.get("activity"))).first<string>("image");
    if (!image) throw new HttpError("There is no certificate design for that activity", 404);
    return { image };
  }
  const given = await readBody(request, MAX_IMAGE + 1000);
  const key = activityKey(given?.activity);
  if (request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM certificate_designs WHERE activity_key = ?").bind(key).run();
    return {};
  }
  if (request.method !== "PUT") throw new HttpError("Not allowed", 405);
  const { image } = given;
  if (typeof image !== "string" || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(image)) throw new HttpError("The design must be a JPEG image");
  if (image.length > MAX_IMAGE) throw new HttpError("That image is too large", 413);
  await env.DB.prepare(`INSERT INTO certificate_designs (activity_key, image, updated_at, updated_by) VALUES (?, ?, datetime('now'), ?)
    ON CONFLICT (activity_key) DO UPDATE SET image = excluded.image, updated_at = excluded.updated_at, updated_by = excluded.updated_by`).bind(key, image, who).run();
  return {};
}
