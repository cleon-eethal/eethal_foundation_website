/** Upload a spreadsheet: show what it would change, then save. Shared by the pages under Manage. */

import { readFile, type Row, type Sheet } from "./spreadsheet.ts";
import { PRIMARY, button, el, input, send, type Editor } from "./ui.ts";

interface Preview {
  saved: boolean; added: string[]; changed: { name: string; changes: string[] }[]; unchanged: number; absent: number;
  problems: { row: number; message: string }[];
}

/** A hidden file picker. Click it to start. */
export function uploader<K extends string>(editor: Editor, sheet: Sheet<K>, path: string, count: (n: number) => string, done: (message: string) => Promise<void>): HTMLInputElement {
  function preview(file: string, rows: Row<K>[], ignored: string[], result: Preview): void {
    const lines = (title: string, items: string[]) => (items.length ? [
      el("h3", "mt-3 text-sm font-semibold text-gray-900", `${title} (${items.length})`),
      el("ul", "max-h-60 list-disc overflow-y-auto pl-5 text-sm text-gray-700", ...items.map((item) => el("li", "", item)))] : []);
    const total = result.added.length + result.changed.length;
    const error = editor.errorLine();
    const save = button(`Save ${count(total)}`, PRIMARY, () => void editor.attempt(save, error, async () => {
      const saved = await send<Preview>("POST", path, { rows, apply: true });
      if (!saved.saved) return preview(file, rows, ignored, saved); // something changed since the preview
      await done(`Saved ${saved.added.length} new and ${saved.changed.length} changed.`);
    }));
    editor.open(`Check before saving: ${file}`,
      el("p", "text-sm text-gray-700", `${result.added.length} new, ${result.changed.length} changed, ${result.unchanged} the same. `
        + (result.absent ? `${count(result.absent)} not in this file will be left as they are. ` : "") + "Nothing is saved yet."),
      ...lines("Fix these rows in the file, then upload it again", result.problems.map((p) => `Row ${p.row}: ${p.message}`)),
      ...lines("New", result.added),
      ...lines("Changed", result.changed.map((c) => `${c.name}: ${c.changes.join("; ")}`)),
      ...lines("Columns not used", ignored),
      error,
      el("div", "mt-4 flex gap-3", ...(total && !result.problems.length ? [save] : []), editor.cancel()));
  }

  const picker = input("file");
  picker.accept = ".xlsx,.csv";
  picker.className = "hidden";
  picker.setAttribute("aria-label", "Spreadsheet to upload");
  picker.addEventListener("change", async () => {
    const file = picker.files?.[0];
    if (!file) return;
    try {
      const { rows, ignored } = await readFile(file, sheet);
      preview(file.name, rows, ignored, await send<Preview>("POST", path, { rows, apply: false }));
    } catch (reason) {
      editor.open("Could not use that file", el("p", "text-sm text-red-700", (reason as Error).message), el("div", "mt-4", editor.cancel()));
    }
    picker.value = ""; // so the same file can be chosen again after a fix
  });
  return picker;
}
