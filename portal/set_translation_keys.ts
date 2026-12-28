/**
 * Set the keys that every admin uses for translation worksheets. See README.md.
 *   npm run set-translation-keys                 the sample database
 *   npm run set-translation-keys -- NAME         portal/data/NAME
 *   npm run set-translation-keys -- production
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { parseEnv } from "node:util";
import { sealKeys, tried } from "./src/translation.ts";

process.chdir(import.meta.dirname);
const CONFIG = join(homedir(), ".config/eethal/translation.json");

/** Ask for a line. What is typed is not shown if it is secret. */
async function ask(question: string, secret = false): Promise<string> {
  process.stdout.write(question);
  const output = secret ? new Writable({ write: (_chunk, _encoding, done) => done() }) : process.stdout;
  const lines = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
  lines.on("SIGINT", () => process.exit(130));
  const answer = await lines.question("");
  lines.close();
  if (secret) process.stdout.write("\n");
  return answer.trim();
}

async function main(): Promise<void> {
  const name = process.argv[2] ?? "";
  let where: string[];
  if (name === "production") where = ["--remote"];
  else {
    if (name && !/^[\w-]+$/.test(name)) throw new Error(`'${name}' is not a usable database name.`);
    const state = name ? `data/${name}` : ".wrangler/state";
    if (!existsSync(`${state}/v3/d1`)) throw new Error(`No database in portal/${state}. Start it once with: npm run dev${name ? ` -- ${name}` : ""}`);
    where = ["--local", "--persist-to", state];
  }
  const secret = existsSync(".dev.vars") ? parseEnv(readFileSync(".dev.vars", "utf8")).GOOGLE_CLIENT_SECRET : "";
  if (!secret) throw new Error("GOOGLE_CLIENT_SECRET is missing from portal/.dev.vars. It protects the keys.");
  if (!existsSync(CONFIG)) throw new Error(`Create ${CONFIG} first; see portal/README.md`);
  const config = JSON.parse(readFileSync(CONFIG, "utf8"));
  const googleKey = readFileSync(config.google_key_file, "utf8");

  const chatGptKey = await ask("Azure key (not shown as you paste): ", true);
  console.log("Trying both keys...");
  const { folder, address, deployment, email } = await tried({ googleKey, chatGptKey, folder: config.folder, address: config.chatgpt_address, deployment: config.chatgpt_deployment });
  if (name === "production" && await ask("Both work. Every admin of the real portal will use them. Type yes to save: ") !== "yes") throw new Error("Nothing was changed.");

  const sealed = await sealKeys({ GOOGLE_CLIENT_SECRET: secret } as Parameters<typeof sealKeys>[0], googleKey, chatGptKey);
  const text = (value: string) => `'${value.replaceAll("'", "''")}'`;
  const values = [sealed.google, email, folder, sealed.chatGpt, address, deployment].map(text).join(", ");
  // Setting the keys again keeps the folder and model that admins have chosen since.
  execFileSync("npx", ["wrangler", "d1", "execute", "eethal-portal", ...where, "--yes", "--command",
    `INSERT INTO translation_settings (id, google_key, google_email, folder_id, chatgpt_key, chatgpt_address, chatgpt_deployment, updated_at, updated_by)
     VALUES (1, ${values}, datetime('now'), 'command line')
     ON CONFLICT (id) DO UPDATE SET google_key = excluded.google_key, google_email = excluded.google_email, chatgpt_key = excluded.chatgpt_key,
       chatgpt_address = excluded.chatgpt_address, updated_at = excluded.updated_at, updated_by = excluded.updated_by`],
    { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" } });
  console.log(`Saved. Every admin of ${name || "the sample database"} can now make worksheets.`);
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
