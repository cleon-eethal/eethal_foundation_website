/** Read volunteer details or team contacts from an .xlsx or .csv file, and write volunteers as .csv. Runs in the browser. */

export interface Details {
  name: string; student_email: string; parent_email: string; organization: string; team: string;
}
export type Row<K extends string> = Partial<Record<K, string>> & { row: number };

/** The columns a spreadsheet may have. The first heading for each is the usual one; capitals, spaces and punctuation do not matter. */
export interface Sheet<K extends string> { needs: K; headings: [key: K, ...headings: string[]][] }
export const VOLUNTEERS: Sheet<keyof Details> = { needs: "name", headings: [
  ["name", "Student Name", "Name"], ["student_email", "Student's Email", "Student Email"], ["parent_email", "Parent email", "Parent's Email"],
  ["team", "Team"], ["organization", "Organization", "Organization Name"],
] };
/** Both email columns are used, as one list. */
export const CONTACTS: Sheet<"organization" | "team" | "class_teachers" | "cc_emails"> = { needs: "team", headings: [
  ["organization", "Organization Name", "Organization"], ["team", "Team"], ["class_teachers", "Class teachers", "Class teacher"], ["cc_emails", "CC Email", "CC Emails"],
] };
const tidy = (heading: string) => heading.toLowerCase().replace(/[^\p{L}]/gu, "");

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [[""]];
  let quoted = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const row = rows[rows.length - 1];
    const char = text[i];
    if (quoted && char === '"' && text[i + 1] === '"') { row[row.length - 1] += '"'; i++; }
    else if (char === '"') quoted = !quoted;
    else if (quoted) row[row.length - 1] += char;
    else if (char === ",") row.push("");
    else if (char === "\n") rows.push([""]);
    else if (char !== "\r") row[row.length - 1] += char;
  }
  if (quoted) throw new Error("This file looks cut off: a quotation mark is never closed.");
  return rows;
}

export function toCsv(volunteers: Details[]): string {
  const cell = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
  const lines = [VOLUNTEERS.headings.map(([, heading]) => heading), ...volunteers.map((v) => VOLUNTEERS.headings.map(([key]) => cell(v[key])))];
  return "\ufeff" + lines.map((line) => line.join(",") + "\r\n").join(""); // the mark makes Excel read Tamil correctly
}

/** Turn a grid with a heading row into rows. Blank rows are skipped. */
export function toRows<K extends string>(grid: string[][], { needs, headings: known }: Sheet<K>): { rows: Row<K>[]; ignored: string[] } {
  const [headings = [], ...lines] = grid;
  const keys = new Map(known.flatMap(([key, ...names]) => names.map((name) => [tidy(name), key] as [string, K])));
  const usual = (wanted: K) => known.find(([key]) => key === wanted)![1];
  const columns = headings.map((heading) => keys.get(tidy(heading)));
  if (!columns.includes(needs)) throw new Error(`The first row needs a “${usual(needs)}” heading.`);
  const repeated = columns.find((column, i) => column && columns.indexOf(column) !== i);
  if (repeated) throw new Error(`Two columns look like “${usual(repeated)}”. Keep one.`);
  const rows: Row<K>[] = [];
  lines.forEach((line, index) => {
    const row = { row: index + 2 } as Row<K>;
    columns.forEach((column, i) => {
      const value = (line[i] ?? "").trim();
      if (column && value) (row as Record<string, unknown>)[column] = value;
    });
    if (Object.keys(row).length > 1) rows.push(row);
  });
  return { rows, ignored: headings.filter((heading, i) => heading.trim() && !columns[i]) };
}

/** An .xlsx file is a zip of XML files. Returns a function that reads one of them. */
function openZip(buffer: ArrayBuffer): (path: string) => Promise<Document | null> {
  const view = new DataView(buffer);
  const files = new Map<string, { method: number; size: number; at: number }>();
  let end = buffer.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip file");
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left--) {
    const nameLength = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(new Uint8Array(buffer, at + 46, nameLength));
    files.set(name, { method: view.getUint16(at + 10, true), size: view.getUint32(at + 20, true), at: view.getUint32(at + 42, true) });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return async (path) => {
    const file = files.get(path);
    if (!file) return null;
    const start = file.at + 30 + view.getUint16(file.at + 26, true) + view.getUint16(file.at + 28, true);
    const packed = new Blob([buffer.slice(start, start + file.size)]);
    if (file.method !== 0 && file.method !== 8) throw new Error("unknown compression");
    const stream = file.method === 8 ? packed.stream().pipeThrough(new DecompressionStream("deflate-raw")) : packed.stream();
    const xml = new DOMParser().parseFromString(await new Response(stream).text(), "application/xml");
    if (xml.getElementsByTagName("parsererror").length) throw new Error("bad XML");
    return xml;
  };
}

const all = (node: Document | Element, tag: string) => [...node.getElementsByTagNameNS("*", tag)];
// Leaves out pronunciation guides (rPh), which are not part of the text.
const textOf = (node: Element) => all(node, "t").filter((t) => t.parentElement?.localName !== "rPh").map((t) => t.textContent).join("");

async function readXlsx(buffer: ArrayBuffer): Promise<string[][]> {
  const open = openZip(buffer);
  const sheet = all((await open("xl/workbook.xml"))!, "sheet")[0];
  const id = [...sheet.attributes].find((a) => a.localName === "id")!.value;
  const target = all((await open("xl/_rels/workbook.xml.rels"))!, "Relationship").find((r) => r.getAttribute("Id") === id)!.getAttribute("Target")!;
  const page = (await open(target.startsWith("/") ? target.slice(1) : `xl/${target}`))!;
  const strings = await open("xl/sharedStrings.xml");
  const shared = strings ? all(strings, "si").map(textOf) : [];

  const grid: string[][] = [];
  for (const cell of all(page, "c")) {
    const [, letters, row] = /^([A-Z]+)(\d+)$/.exec(cell.getAttribute("r")!)!;
    const column = [...letters].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0) - 1;
    const value = all(cell, "v")[0]?.textContent ?? "";
    const type = cell.getAttribute("t");
    (grid[Number(row) - 1] ??= [])[column] = type === "s" ? shared[Number(value)] : type === "inlineStr" ? textOf(cell) : value;
  }
  return Array.from(grid, (row) => Array.from(row ?? [], (value) => value ?? ""));
}

export async function readFile<K extends string>(file: File, sheet: Sheet<K>): Promise<{ rows: Row<K>[]; ignored: string[] }> {
  if (file.size > 5_000_000) throw new Error("That file is too large.");
  if (/\.csv$/i.test(file.name)) return toRows(parseCsv(await file.text()), sheet);
  if (!/\.xlsx$/i.test(file.name)) throw new Error("Choose an .xlsx or .csv file.");
  let grid;
  try {
    grid = await readXlsx(await file.arrayBuffer());
  } catch {
    throw new Error("Could not read that file. Try downloading it as .csv instead.");
  }
  return toRows(grid, sheet);
}
