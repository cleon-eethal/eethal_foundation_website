/**
 * Emails a volunteer's report and certificates through Gmail, to the volunteer and
 * their parent, copying their teachers and the coordinators.
 *
 * The browser makes the attachments, already encoded for email, because Cloudflare
 * allows very little computing. Who an email goes to is always decided here.
 */

import { HttpError, isLocal, readBody, readEmails, readText, type Env } from "./http.ts";

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.send";
const TOKEN = "https://oauth2.googleapis.com/token";
const SEND = "https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media";
const SENDER = "Eethal Foundation";
const MAX_MESSAGE = 15_000_000;
/** The only request that is not JSON: one line of JSON, then the attachments. */
export const MAIL_TYPE = "application/x-portal-mail";

const SUBJECT = "Volunteer Certificates - {name}";
const BODY = `Dear {name},

Thank you for your dedicated service as a volunteer with Eethal Foundation in our {programs} during {period}.

Your time, consistency, and willingness to volunteer have played an important role in the success of our initiatives. We deeply value your contribution and the positive impact you have created through your efforts.

As a token of our appreciation, please find your volunteer report and Certificate of Appreciation attached.

We wish you all the very best and hope you will continue to stay connected with Eethal in the years ahead.

Warm regards,

Eethal Foundation

PS: If there are any errors or omissions in the certificates, please contact your class teacher or reply to this email.`;

// ---- The Gmail account ----

const bytesOf = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const base64 = (bytes: Uint8Array) => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};

async function tokenKey(env: Env): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`portal mail token:${env.GOOGLE_CLIENT_SECRET}`));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function connect(env: Env, email: string, refreshToken: string, who: string): Promise<void> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await tokenKey(env), new TextEncoder().encode(refreshToken)));
  await env.DB.prepare(`INSERT INTO mail_account (id, email, token, connected_at, connected_by) VALUES (1, ?, ?, datetime('now'), ?)
    ON CONFLICT (id) DO UPDATE SET email = excluded.email, token = excluded.token, connected_at = excluded.connected_at, connected_by = excluded.connected_by`)
    .bind(email, `${base64(iv)}.${base64(sealed)}`, who).run();
}

const RECONNECT = "Gmail needs to be connected again, under Manage > Email";

async function accessToken(env: Env, sealed: string): Promise<string> {
  let refresh_token: string;
  try {
    const [iv, data] = sealed.split(".").map(bytesOf);
    refresh_token = new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await tokenKey(env), data));
  } catch {
    throw new HttpError(RECONNECT, 409); // the client secret has changed
  }
  const response = await fetch(TOKEN, { method: "POST", body: new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID ?? "", client_secret: env.GOOGLE_CLIENT_SECRET ?? "", refresh_token, grant_type: "refresh_token" }) });
  const answer: { access_token?: string; error?: string } = await response.json<any>().catch(() => ({}));
  if (answer.access_token) return answer.access_token;
  throw answer.error === "invalid_grant" ? new HttpError(RECONNECT, 409) : new HttpError("Gmail did not answer. Nothing was sent. Try again in a minute", 502);
}

const account = (env: Env) => env.DB.prepare("SELECT email, token, connected_at, connected_by FROM mail_account").first<{ email: string; token: string; connected_at: string; connected_by: string }>();

// ---- The words, and who is always copied ----

interface Settings { coordinators: string; subject: string; body: string }
const settings = async (env: Env): Promise<Settings> =>
  await env.DB.prepare("SELECT coordinators, subject, body FROM mail_settings").first<Settings>() ?? { coordinators: "", subject: SUBJECT, body: BODY };

/** A subject and message as typed, tidied. Throws if they cannot be sent. */
function readWords(given: any): { subject: string; body: string } {
  const subject = readText(given?.subject, "Subject");
  if (typeof given.body !== "string") throw new HttpError("The message must be text");
  const body = given.body.normalize("NFC").replace(/\r\n?/g, "\n").trim();
  if (!subject || !body) throw new HttpError("The subject and message cannot be blank");
  if (body.length > 5000) throw new HttpError("The message is too long");
  const unknown = `${subject} ${body}`.match(/\{(?!(?:name|programs|period)\})[^}\n]*\}?/);
  if (unknown) throw new HttpError(`${unknown[0]} is not one of {name}, {programs} and {period}`);
  return { subject, body };
}

async function saveSettings(env: Env, request: Request, who: string) {
  const given = await readBody(request);
  const coordinators = readEmails(given?.coordinators ?? "", "Always copy");
  const { subject, body } = readWords(given);
  await env.DB.prepare(`INSERT INTO mail_settings (id, coordinators, subject, body, updated_at, updated_by) VALUES (1, ?, ?, ?, datetime('now'), ?)
    ON CONFLICT (id) DO UPDATE SET coordinators = excluded.coordinators, subject = excluded.subject, body = excluded.body, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
    .bind(coordinators, subject, body, who).run();
  return {};
}

// ---- One volunteer's email ----

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
/** "2025" for a year or part of one, or "Nov 2025 to Feb 2026". */
export function periodName(first: string, last: string): string {
  if (first.slice(0, 4) === last.slice(0, 4)) return first.slice(0, 4);
  return [first, last].map((d) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`).join(" to ");
}
/** "Spoken English and Translation programs". */
export function programNames(activities: string[]): string {
  if (!activities.length) return "volunteer programs";
  const names = activities.length < 3 ? activities.join(" and ") : `${activities.slice(0, -1).join(", ")} and ${activities.at(-1)}`;
  return `${names} ${activities.length === 1 ? "program" : "programs"}`;
}

const list = (emails: string) => emails.split(", ").filter(Boolean);

interface Work { first: string; last: string; cc_emails: string | null; activity: string | null; team: string | null }

/** Everything about the email except its attachments. from and to are dates, or blank. words replace the usual ones. */
async function compose(env: Env, person: unknown, from: unknown, to: unknown, words?: { subject: string; body: string }) {
  const dates = [from, to].map((date) => {
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new HttpError("Dates must be YYYY-MM-DD");
    return String(date ?? "");
  });
  const who = await env.DB.prepare(
    `SELECT p.name, p.name_key, v.id AS volunteer_id, v.student_email, v.parent_email FROM people p LEFT JOIN volunteers v ON v.name_key = p.name_key WHERE p.id = ?`,
  ).bind(String(person ?? "")).first<{ name: string; name_key: string; volunteer_id: string | null; student_email: string | null; parent_email: string | null }>();
  if (!who) throw new HttpError("That volunteer has no hours", 404);
  const [work, sent] = await env.DB.batch<any>([
    env.DB.prepare(
      `SELECT min(h.service_date) AS first, max(h.service_date) AS last, t.name AS team, t.activity, t.cc_emails
       FROM hours h LEFT JOIN teams t ON t.id = h.team_id
       WHERE h.person_id = ?1 AND (?2 = '' OR h.service_date >= ?2) AND (?3 = '' OR h.service_date <= ?3) GROUP BY h.team_id ORDER BY t.activity, t.name`,
    ).bind(String(person), ...dates),
    env.DB.prepare("SELECT first_date, last_date, test, recipients, status, error, created_at, created_by FROM mail_log WHERE name_key = ? ORDER BY created_at DESC, rowid DESC LIMIT 20").bind(who.name_key),
  ]);
  const teams = work.results as Work[];
  if (!teams.length) throw new HttpError(`${who.name} has no hours in this period`);
  const usual = await settings(env);
  const { subject, body } = words ?? usual;
  const first = teams.reduce((date, t) => (t.first < date ? t.first : date), teams[0].first);
  const last = teams.reduce((date, t) => (t.last > date ? t.last : date), teams[0].last);
  const activities = [...new Set(teams.flatMap((t) => t.activity ?? []))].sort();

  const recipients = list(readEmails(`${who.student_email ?? ""} ${who.parent_email ?? ""}`, "Email"));
  const used = new Set(recipients.map((email) => email.toLowerCase()));
  const copied = list(readEmails([...teams.map((t) => t.cc_emails ?? ""), usual.coordinators].join(" "), "Emails to copy")).filter((email) => !used.has(email.toLowerCase()));
  const blanks: Record<string, string> = { name: who.name, programs: programNames(activities), period: periodName(first, last) };
  const fill = (text: string) => text.replace(/\{(name|programs|period)\}/g, (_, word) => blanks[word]);
  return {
    name: who.name, name_key: who.name_key, listed: who.volunteer_id !== null, first, last, recipients, copied, subject: fill(subject), body: fill(body),
    withoutTeachers: teams.filter((t) => t.team && !t.cc_emails).map((t) => t.team!), history: sent.results,
  };
}

const wrapped = (text: string) => base64(new TextEncoder().encode(text)).replace(/.{76}/g, "$&\r\n");
/** A header that may hold letters outside English. Each piece is short, as email requires. */
const header = (text: string) => (/^[\x20-\x7e]*$/.test(text) ? text
  : [...text].reduce<string[]>((pieces, c) => {
      if (new TextEncoder().encode(pieces.at(-1)! + c).length > 42) pieces.push("");
      pieces[pieces.length - 1] += c;
      return pieces;
    }, [""]).map((piece) => `=?UTF-8?B?${base64(new TextEncoder().encode(piece))}?=`).join("\r\n "));

/** attachments are finished parts of the message, each starting with the boundary. */
export function message(from: string, to: string[], cc: string[], subject: string, body: string, boundary: string, attachments: string): string {
  return [
    `From: ${SENDER} <${from}>`, `To: ${to.join(",\r\n ")}`, ...(cc.length ? [`Cc: ${cc.join(",\r\n ")}`] : []), `Subject: ${header(subject)}`,
    "MIME-Version: 1.0", `Content-Type: multipart/mixed; boundary="${boundary}"`, "",
    `--${boundary}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrapped(body.replace(/\n/g, "\r\n")),
    attachments + `--${boundary}--`, "",
  ].join("\r\n");
}

async function send(env: Env, request: Request, who: string) {
  if (request.headers.get("Content-Type") !== MAIL_TYPE) throw new HttpError("Not allowed", 403);
  const text = await request.text();
  if (text.length > MAX_MESSAGE) throw new HttpError("The attachments are too large to email", 413);
  const end = text.indexOf("\n");
  let given: any;
  try {
    given = JSON.parse(text.slice(0, end));
  } catch {
    throw new HttpError("Could not read the request");
  }
  const attachments = text.slice(end + 1);
  const { person, from, to, boundary } = given ?? {};
  const test = given?.test !== false; // a real email must be asked for
  if (!/^[\w-]{20,60}$/.test(boundary) || !attachments.startsWith(`--${boundary}\r\n`) || !attachments.endsWith("\r\n")) throw new HttpError("The attachments are missing");
  // A laptop often holds a copy of the real volunteers.
  if (!test && isLocal(new URL(request.url))) throw new HttpError("A development copy can only send tests", 403);

  const [sender, email] = await Promise.all([account(env), compose(env, person, from, to, given.body === undefined ? undefined : readWords(given))]);
  if (!sender) throw new HttpError("Connect a Gmail account first, under Manage > Email", 409);
  if (!test && !email.recipients.length) throw new HttpError(`There is no email address for ${email.name}. Add one under Manage > Volunteer info`);
  // What the admin saw must be what is sent, even if someone has edited it since.
  if (!test && JSON.stringify([given.recipients, given.copied]) !== JSON.stringify([email.recipients, email.copied])) {
    throw new HttpError("The addresses have changed since this page was opened. Reload it and check them", 409);
  }
  const recipients = test ? [who.includes("@") ? who : sender.email] : email.recipients;
  const copied = test ? [] : email.copied;
  const subject = test ? `[TEST] ${email.subject}` : email.subject;
  const body = test ? `This is a test. Nobody else received it.\nThe real email would go to: ${email.recipients.join(", ") || "nobody, because no address is listed"}\nCopied: ${email.copied.join(", ") || "nobody"}\n\n----------\n\n${email.body}` : email.body;
  const token = await accessToken(env, sender.token);

  // Checked and recorded in one statement, so two clicks cannot send two emails.
  const id = crypto.randomUUID();
  const { meta } = await env.DB.prepare(
    `INSERT INTO mail_log (id, name, name_key, first_date, last_date, test, recipients, copied, status, created_at, created_by)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'sending', datetime('now'), ?9
     WHERE ?6 = 1 OR ?10 = 1 OR NOT EXISTS (SELECT 1 FROM mail_log WHERE name_key = ?3 AND test = 0 AND status <> 'failed' AND first_date <= ?5 AND last_date >= ?4)`,
  ).bind(id, email.name, email.name_key, email.first, email.last, Number(test), recipients.join(", "), copied.join(", "), who, Number(given.again === true)).run();
  if (!meta.changes) throw new HttpError(`${email.name} has already been emailed about these dates`, 409);
  const finish = (status: string, error = "") => env.DB.prepare("UPDATE mail_log SET status = ?, error = ? WHERE id = ?").bind(status, error, id).run();

  let response: Response;
  try {
    response = await fetch(SEND, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "message/rfc822" },
      body: message(sender.email, recipients, copied, subject, body, boundary, attachments) });
  } catch {
    await finish("sending", "The connection to Gmail was lost");
    throw new HttpError("The connection to Gmail was lost, so this may or may not have been sent. Look in Gmail's Sent folder before trying again", 502);
  }
  if (!response.ok) {
    const { error } = await response.json<any>().catch(() => ({}));
    const reason = String(error?.message ?? `error ${response.status}`).slice(0, 300);
    // After a fault at Gmail's end nobody can say whether the email went out.
    await finish(response.status >= 500 ? "sending" : "failed", reason);
    throw new HttpError(response.status >= 500 ? "Gmail had a problem, so this may or may not have been sent. Look in Gmail's Sent folder before trying again" : `Gmail refused to send this: ${reason}`, 502);
  }
  await finish("sent");
  return { recipients, copied };
}

export async function mail(env: Env, request: Request, action: string | null, who: string): Promise<unknown> {
  const { method } = request;
  if (action === "send" && method === "POST") return send(env, request, who);
  if (action === "preview" && method === "GET") {
    const { searchParams } = new URL(request.url);
    const [sender, { name_key, ...email }] = await Promise.all([account(env), compose(env, searchParams.get("person"), searchParams.get("from"), searchParams.get("to"))]);
    return { ...email, sender: sender && `${SENDER} <${sender.email}>`, tester: who.includes("@") ? who : sender?.email ?? "", testOnly: isLocal(new URL(request.url)) };
  }
  if (action === null && method === "GET") {
    const [sender, words, log] = await Promise.all([account(env), settings(env),
      env.DB.prepare("SELECT name, first_date, last_date, test, recipients, copied, status, error, created_at, created_by FROM mail_log ORDER BY created_at DESC, rowid DESC LIMIT 200").all()]);
    return { account: sender && { email: sender.email, connected_at: sender.connected_at, connected_by: sender.connected_by }, settings: words, log: log.results };
  }
  if (action === null && method === "PUT") return saveSettings(env, request, who);
  if (action === null && method === "DELETE") {
    await env.DB.prepare("DELETE FROM mail_account").run();
    return {};
  }
  throw new HttpError("Not allowed", 405);
}
