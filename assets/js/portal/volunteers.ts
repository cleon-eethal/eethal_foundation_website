/** Manage > Volunteer info. */

import { VOLUNTEERS, toCsv, type Details } from "./spreadsheet.ts";
import { getTeams } from "./teams.ts";
import { uploader } from "./upload.ts";
import { Editor, LINK, PRIMARY, SECONDARY, button, download, el, field, get, hours, input, select, send, table } from "./ui.ts";

type Volunteer = Details & { id: string; team_id: string | null; minutes: number | null };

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

  const picker = uploader(editor, VOLUNTEERS, "volunteers/upload", people, done);
  const save = () => download(new Blob([toCsv(volunteers)], { type: "text/csv" }), `volunteers-${new Date().toISOString().slice(0, 10)}.csv`);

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
      button("Upload spreadsheet", SECONDARY, () => picker.click()), picker, button("Download list", SECONDARY, save)),
    editor.message, editor.panel, list);
}
