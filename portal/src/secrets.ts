/** Encrypts what is kept in the database but must not be readable in a copy of it. */

import type { Env } from "./http.ts";

export const bytesOf = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
export const base64 = (bytes: Uint8Array) => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};

/** Each purpose has its own key, so one secret cannot be passed off as another. */
async function keyFor(env: Env, purpose: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${purpose}:${env.GOOGLE_CLIENT_SECRET}`));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function seal(env: Env, purpose: string, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFor(env, purpose), new TextEncoder().encode(text)));
  return `${base64(iv)}.${base64(sealed)}`;
}

/** Throws if GOOGLE_CLIENT_SECRET has changed since it was sealed. */
export async function unseal(env: Env, purpose: string, sealed: string): Promise<string> {
  const [iv, data] = sealed.split(".").map(bytesOf);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await keyFor(env, purpose), data));
}
