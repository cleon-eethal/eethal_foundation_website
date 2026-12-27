export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** Set only by dev.sh. Never set this on a deployed site. */
  LOCAL_ADMIN?: string;
}

/** An error whose message is safe to show. */
export class HttpError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const MAX_BODY = 1_000_000;

export async function readBody(request: Request): Promise<any> {
  const text = await request.text();
  if (text.length > MAX_BODY) throw new HttpError("That is too much data for one upload", 413);
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError("Could not read the request");
  }
}

/** Tidy one typed value, or throw if it is unusable. */
export function readText(value: unknown, label: string): string {
  if (typeof value !== "string") throw new HttpError(`${label} must be text`);
  const text = value.normalize("NFC").replace(/\s+/g, " ").trim();
  if (text.length > 200) throw new HttpError(`${label} is too long`);
  // Spreadsheet programs would run these as formulas when a download is opened.
  if (/^[=+\-@]/.test(text)) throw new HttpError(`${label} cannot start with ${text[0]}`);
  return text;
}
