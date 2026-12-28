/**
 * Sign in with Google. Google says who someone is; the admins table says whether
 * they may come in. That table is checked on every request, so removing an admin
 * takes effect at once.
 */

import { HttpError, isLocal, type Env } from "./http.ts";
import { GMAIL_SCOPE, connect } from "./mail.ts";

const SESSION_DAYS = 7;
const SIGN_IN_SECONDS = 600;
const GOOGLE = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
const sha256 = async (text: string) => base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));

/** Cookies are only sent over https, except on the local dev server. */
const cookieName = (url: URL, name: string) => (isLocal(url) ? name : `__Host-${name}`);

function setCookie(url: URL, name: string, value: string, seconds: number): string {
  return `${cookieName(url, name)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${isLocal(url) ? "" : "; Secure"}`;
}

function readCookie(request: Request, name: string): string {
  const wanted = cookieName(new URL(request.url), name);
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, value = ""] = part.trim().split("=");
    if (key === wanted) return value;
  }
  return "";
}

function redirect(to: string, cookies: string[] = []): Response {
  const headers = new Headers({ Location: to, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 302, headers });
}

/** The email of the admin who is asking, or null. */
export async function admin(request: Request, env: Env): Promise<string | null> {
  if (env.LOCAL_ADMIN && isLocal(new URL(request.url))) return env.LOCAL_ADMIN;
  const token = readCookie(request, "portal-session");
  if (!token) return null;
  return env.DB.prepare("SELECT a.email FROM sessions s JOIN admins a ON a.email = s.email WHERE s.token_hash = ? AND s.expires_at > datetime('now')")
    .bind(await sha256(token)).first<string>("email");
}

/** Send someone to Google: to sign in, or for an admin to let the portal send from their Gmail. */
async function login(url: URL, env: Env, gmail = false): Promise<Response> {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return redirect(gmail ? "/portal/?gmail=setup" : "/portal/?signin=setup");
  const [state, nonce, verifier] = [random(), random(), random()];
  const query = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: `${url.origin}/auth/callback`, response_type: "code", scope: gmail ? `openid email ${GMAIL_SCOPE}` : "openid email",
    state, nonce, code_challenge: await sha256(verifier), code_challenge_method: "S256", prompt: gmail ? "consent select_account" : "select_account",
    ...(gmail && { access_type: "offline" }), // so that it keeps working later
  });
  return redirect(`${GOOGLE}?${query}`, [setCookie(url, "portal-signin", [state, nonce, verifier, gmail ? "gmail" : "signin"].join("."), SIGN_IN_SECONDS)]);
}

/** Exchange Google's one-time code for the person's email and what they allowed. Throws unless everything matches. */
async function fromGoogle(request: Request, url: URL, env: Env): Promise<{ email: string; scope: string; refreshToken?: string }> {
  const [state, nonce, verifier] = readCookie(request, "portal-signin").split(".");
  const code = url.searchParams.get("code");
  if (!state || !nonce || !verifier || !code || url.searchParams.get("state") !== state) throw new Error("Sign-in was not started in this browser");
  const response = await fetch(GOOGLE_TOKEN, {
    method: "POST",
    body: new URLSearchParams({
      code, client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: `${url.origin}/auth/callback`, grant_type: "authorization_code", code_verifier: verifier,
    }),
  });
  if (!response.ok) throw new Error(`Google answered ${response.status}`);
  const { id_token, scope = "", refresh_token } = await response.json<{ id_token: string; scope?: string; refresh_token?: string }>();
  // The token came straight from Google over https, so its signature does not need checking.
  const bytes = Uint8Array.from(atob(id_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const claims = JSON.parse(new TextDecoder().decode(bytes));
  const valid = ["https://accounts.google.com", "accounts.google.com"].includes(claims.iss) && claims.aud === env.GOOGLE_CLIENT_ID
    && claims.nonce === nonce && claims.exp > Date.now() / 1000 && claims.email_verified === true && typeof claims.email === "string";
  if (!valid) throw new Error("Google's answer did not match this sign-in");
  return { email: claims.email.toLowerCase(), scope, refreshToken: refresh_token };
}

/** Back from Google after an admin chose the Gmail account to send from. */
async function connected(request: Request, url: URL, env: Env): Promise<Response> {
  const finished = setCookie(url, "portal-signin", "", 0);
  const who = await admin(request, env);
  if (!who) return redirect("/portal/", [finished]);
  try {
    const { email, scope, refreshToken } = await fromGoogle(request, url, env);
    if (!scope.split(" ").includes(GMAIL_SCOPE) || !refreshToken) return redirect("/portal/?gmail=refused", [finished]);
    await connect(env, email, refreshToken, who);
  } catch (error) {
    console.error("Connecting Gmail failed:", (error as Error).message);
    return redirect("/portal/?gmail=failed", [finished]);
  }
  return redirect("/portal/?gmail=connected", [finished]);
}

async function callback(request: Request, url: URL, env: Env): Promise<Response> {
  if (readCookie(request, "portal-signin").split(".")[3] === "gmail") return connected(request, url, env);
  const finished = setCookie(url, "portal-signin", "", 0);
  let email: string;
  try {
    ({ email } = await fromGoogle(request, url, env));
  } catch (error) {
    console.error("Sign-in failed:", (error as Error).message);
    return redirect("/portal/?signin=failed", [finished]);
  }
  if (!await env.DB.prepare("SELECT 1 FROM admins WHERE email = ?").bind(email).first()) return redirect("/portal/?signin=denied", [finished]);
  const token = random();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= datetime('now')"),
    env.DB.prepare("INSERT INTO sessions (token_hash, email, expires_at) VALUES (?, ?, datetime('now', ?))").bind(await sha256(token), email, `+${SESSION_DAYS} days`),
  ]);
  return redirect("/portal/", [finished, setCookie(url, "portal-session", token, SESSION_DAYS * 86400)]);
}

async function logout(request: Request, url: URL, env: Env): Promise<Response> {
  const token = readCookie(request, "portal-session");
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  return Response.json({}, { headers: { "Set-Cookie": setCookie(url, "portal-session", "", 0), "Cache-Control": "no-store" } });
}

/** For the site header. Anyone may ask, so it says nothing about who is signed in. */
async function status(request: Request, env: Env): Promise<Response> {
  const who = await admin(request, env);
  // The laptop's stand-in admin never signed in, so cannot sign out.
  return Response.json({ signedIn: who !== null, canSignOut: who !== null && who !== env.LOCAL_ADMIN }, { headers: { "Cache-Control": "no-store" } });
}

/** /auth/login, /auth/gmail, /auth/callback, /auth/logout and /auth/status. */
export async function auth(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (url.protocol === "http:" && !isLocal(url)) return redirect(url.href.replace("http:", "https:"));
  if (request.method === "GET" && url.pathname === "/auth/login") return login(url, env);
  if (request.method === "GET" && url.pathname === "/auth/gmail") return await admin(request, env) ? login(url, env, true) : redirect("/portal/");
  if (request.method === "GET" && url.pathname === "/auth/callback") return callback(request, url, env);
  if (request.method === "GET" && url.pathname === "/auth/status") return status(request, env);
  if (request.method === "POST" && url.pathname === "/auth/logout") return logout(request, url, env);
  throw new HttpError("Not found", 404);
}
