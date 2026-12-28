export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** Set only by dev.sh. Never set this on a deployed site. */
  LOCAL_ADMIN?: string;
  /** From Google Cloud. Set with "wrangler secret put", or in .dev.vars on a laptop. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}

export const isLocal = ({ hostname }: URL) => hostname === "localhost" || hostname === "127.0.0.1";

/** An error whose message is safe to show. */
export class HttpError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const MAX_BODY = 1_000_000;

export async function readBody(request: Request, largest = MAX_BODY): Promise<any> {
  const text = await request.text();
  if (text.length > largest) throw new HttpError("That is too much data for one upload", 413);
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError("Could not read the request");
  }
}

/** Tidy one typed value, or throw if it is unusable. */
export function readText(value: unknown, label: string, longest = 200): string {
  if (typeof value !== "string") throw new HttpError(`${label} must be text`);
  const text = value.normalize("NFC").replace(/\s+/g, " ").trim();
  if (text.length > longest) throw new HttpError(`${label} is too long`);
  // Spreadsheet programs would run these as formulas when a download is opened.
  if (/^[=+\-@]/.test(text)) throw new HttpError(`${label} cannot start with ${text[0]}`);
  return text;
}

/** One email address, or blank. */
export function readEmail(value: unknown, label: string): string {
  const text = readText(value, label);
  if (text && !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(text)) throw new HttpError(`${label} is not one valid address`);
  return text;
}

/** Any number of email addresses, separated by commas, semicolons or spaces. Gives them back as "a@b.org, c@d.org". */
export function readEmails(value: unknown, label: string): string {
  const found = new Map<string, string>();
  for (const part of readText(value, label, 1000).split(/[,;\s]+/)) {
    const email = readEmail(part, `${label}: “${part}”`);
    if (email && !found.has(email.toLowerCase())) found.set(email.toLowerCase(), email);
  }
  return [...found.values()].join(", ");
}
