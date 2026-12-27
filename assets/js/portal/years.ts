/** Manage > Years: the Google Drive folder the sync reads for each year. */

import { Editor, LINK, PRIMARY, button, el, field, get, hours, input, send, table, type Child } from "./ui.ts";

interface Year { year: number; folder_id: string; active: number }
interface Log { google_id: string; year: number; name: string; status: "read" | "skipped" | "missing"; note: string; entries: number; minutes: number | null }

export const sheetAddress = (id: string) => `https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/edit`;
const folderAddress = (id: string) => `https://drive.google.com/drive/folders/${encodeURIComponent(id)}`;

export function newTabLink(label: string, address: string, className = LINK): HTMLElement {
  const node = el("a", className, label) as HTMLAnchorElement;
  node.href = address;
  node.target = "_blank";
  node.rel = "noopener noreferrer";
  return node;
}

export async function showYears(root: HTMLElement): Promise<void> {
  let years: Year[] = [];
  let logs: Log[] = [];
  const editor = new Editor();
  const list = el("div");

  const load = async () => {
    ({ years, logs } = await get<{ years: Year[]; logs: Log[] }>("years"));
    draw();
  };
  const done = async (text: string) => {
    editor.close();
    await load();
    editor.message.textContent = text;
  };

  function edit(old: Year | null): void {
    const year = input("number");
    year.min = "2010";
    year.max = "2100";
    year.required = true;
    year.value = String(old?.year ?? (years[0]?.year ?? new Date().getFullYear() - 1) + 1);
    year.disabled = Boolean(old);
    const folder = input("url");
    folder.required = true;
    folder.placeholder = "https://drive.google.com/drive/folders/…";
    folder.value = old ? folderAddress(old.folder_id) : "";
    const active = input("checkbox");
    active.checked = old ? Boolean(old.active) : true;
    active.className = "rounded border-gray-300 text-eethal-600";
    editor.form(old ? `Edit ${old.year}` : "Add a year", [
      field("Year", year), field("Google Drive folder link", folder),
      el("label", "flex items-center gap-2 text-sm font-medium text-gray-700", active, "Sync this year"),
      el("p", "text-sm text-gray-600 sm:col-span-2 lg:col-span-3",
        "Share the folder with the sync's service account as Viewer. Turn syncing off once a year is final; its hours are kept."),
    ], async () => {
      await send(old ? "PUT" : "POST", old ? `years/${old.year}` : "years", { year: Number(year.value), folder: folder.value, active: active.checked });
      await done(`Saved ${year.value}. This takes effect at the next sync.`);
    }, old ? {
      warning: `Remove ${old.year} from the sync? Its hours are kept.`,
      run: async () => { await send("DELETE", `years/${old.year}`); await done(`Removed ${old.year}.`); },
    } : undefined);
  }

  const statusOf = (log: Log): Child => log.status === "read" ? "Read" : el("span", log.status === "missing" ? "text-red-700" : "text-gray-600", `${log.status === "missing" ? "Not found" : "Not read"}: ${log.note}`);

  function draw(): void {
    list.replaceChildren(...years.map((y) => el("section", "border-t border-gray-200 pt-4",
      el("div", "flex flex-wrap items-baseline gap-4 px-4 pb-2", el("h2", "text-lg font-semibold text-gray-900", String(y.year)),
        el("span", `text-sm ${y.active ? "text-green-800" : "text-gray-600"}`, y.active ? "Syncing" : "Not syncing"),
        newTabLink("Open folder", folderAddress(y.folder_id), `text-sm ${LINK}`), button("Edit year", `text-sm ${LINK}`, () => edit(y))),
      table(["Sheet", "Status", "Entries", "Hours"], logs.filter((l) => l.year === y.year).map((l) => [
        newTabLink(l.name, sheetAddress(l.google_id)), statusOf(l), l.entries.toLocaleString(), hours(l.minutes)]), [2, 3], "Nothing found yet. Logs appear after the next sync."))));
    if (!years.length) list.replaceChildren(el("p", "p-6 text-gray-600", "Start by adding a year and its Google Drive folder."));
  }

  await load();
  root.replaceChildren(
    el("p", "px-4 pt-4 text-sm text-gray-700", "The sync reads every Google Sheet with “volunteer log” in its name in these folders and their subfolders."),
    el("div", "p-4", button("Add a year", PRIMARY, () => edit(null))), editor.message, editor.panel, list);
}
