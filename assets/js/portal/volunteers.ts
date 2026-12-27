/** Manage > Volunteer info. */

import { readFile, toCsv, type Details, type UploadRow } from "./spreadsheet.ts";
import { getTeams } from "./teams.ts";
import { Editor, LINK, PRIMARY, SECONDARY, button, el, field, get, hours, input, select, send, table } from "./ui.ts";

type Volunteer = Details & { id: string; team_id: string | null; minutes: number | null };
interface Preview {
  saved: boolean; added: string[]; changed: { name: string; changes: string[] }[]; unchanged: number; absent: number;
  problems: { row: number; message: string }[];
}

const people = (n: number) => `${n} ${n === 1 ? "volunteer" : "volunteers"}`;

export async function showVolunteers(root: HTMLElement): Promise<void> {
  let volunteers: Volunteer[] = [];
  const { teams } = await getTeams();
  const search = input("search");
  const editor = new Editor();
  const list = el("div");

  const load = async () => {
    ({ volunteers } = await get<{ volunteers: Volunteer[] }>("volunteers"));
    draw();
  };
  const done = async (text: string) => {
    editor.close();
    await load();
    editor.message.textContent = text;
  };

  function edit(volunteer: Volunteer | null): void {
    const make = (key: "name" | "student_email" | "parent_email", type: string) => {
      const node = input(type);
      node.value = volunteer?.[key] ?? "";
      node.maxLength = 200;
      node.autocomplete = "off";
      return node;
    };
    const name = make("name", "text");
    name.required = true;
    const student = make("student_email", "email");
    const parent = make("parent_email", "email");
    const team = select("No team", teams.map((t) => [t.id, `${t.organization} / ${t.name}`]));
    team.value = volunteer?.team_id ?? "";
    editor.form(volunteer ? `Edit ${volunteer.name}` : "Add a volunteer",
      [field("Student name", name), field("Student email", student), field("Parent email", parent), field("Team", team)],
      async () => {
        const details = { name: name.value, student_email: student.value, parent_email: parent.value, team_id: team.value || null };
        await send(volunteer ? "PUT" : "POST", volunteer ? `volunteers/${volunteer.id}` : "volunteers", details);
        await done(`Saved ${name.value.trim()}.`);
      }, volunteer ? {
        warning: `Delete ${volunteer.name}'s details? This cannot be undone. Hours are kept.`,
        run: async () => { await send("DELETE", `volunteers/${volunteer.id}`); await done(`Deleted ${volunteer.name}.`); },
      } : undefined);
  }

  function preview(file: string, rows: UploadRow[], ignored: string[], result: Preview): void {
    const lines = (title: string, items: string[]) => (items.length ? [
      el("h3", "mt-3 text-sm font-semibold text-gray-900", `${title} (${items.length})`),
      el("ul", "max-h-60 list-disc overflow-y-auto pl-5 text-sm text-gray-700", ...items.map((item) => el("li", "", item)))] : []);
    const total = result.added.length + result.changed.length;
    const error = editor.errorLine();
    const save = button(`Save ${people(total)}`, PRIMARY, () => void editor.attempt(save, error, async () => {
      const saved = await send<Preview>("POST", "volunteers/upload", { rows, apply: true });
      if (!saved.saved) return preview(file, rows, ignored, saved); // something changed since the preview
      await done(`Saved ${saved.added.length} new and ${saved.changed.length} changed.`);
    }));
    editor.open(`Check before saving: ${file}`,
      el("p", "text-sm text-gray-700", `${result.added.length} new, ${result.changed.length} changed, ${result.unchanged} the same. `
        + (result.absent ? `${people(result.absent)} not in this file will be left as they are. ` : "") + "Nothing is saved yet."),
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
  picker.setAttribute("aria-label", "Spreadsheet of volunteers");
  picker.addEventListener("change", async () => {
    const file = picker.files?.[0];
    if (!file) return;
    try {
      const { rows, ignored } = await readFile(file);
      preview(file.name, rows, ignored, await send<Preview>("POST", "volunteers/upload", { rows, apply: false }));
    } catch (reason) {
      editor.open("Could not use that file", el("p", "text-sm text-red-700", (reason as Error).message), el("div", "mt-4", editor.cancel()));
    }
    picker.value = ""; // so the same file can be chosen again after a fix
  });

  function download(): void {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([toCsv(volunteers)], { type: "text/csv" }));
    link.download = `volunteers-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  function draw(): void {
    const words = search.value.toLowerCase().trim();
    const shown = volunteers.filter((v) => [v.name, v.student_email, v.parent_email, v.organization, v.team].some((text) => text.toLowerCase().includes(words)));
    list.replaceChildren(
      el("p", "px-4 pb-3 text-sm text-gray-600", words ? `${shown.length} of ${people(volunteers.length)}` : people(volunteers.length)),
      table(["Name", "Student email", "Parent email", "Organization", "Team", "Hours"], shown.map((v) => [
        button(v.name, LINK, () => edit(v)), v.student_email, v.parent_email, v.organization, v.team,
        v.minutes === null ? "–" : hours(v.minutes)]), [5], volunteers.length ? "Nobody matches that search." : "Nobody is listed yet. Add a volunteer or upload a spreadsheet."));
  }

  search.addEventListener("input", draw);
  await load();
  root.replaceChildren(
    el("div", "flex flex-wrap items-end gap-3 p-4", field("Search volunteer info", search), button("Add a volunteer", PRIMARY, () => edit(null)),
      button("Upload spreadsheet", SECONDARY, () => picker.click()), picker, button("Download list", SECONDARY, download)),
    editor.message, editor.panel, list);
}
