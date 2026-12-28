/** Manage > Organizations & teams: the organizations and teams that spreadsheets may use. */

import { CONTACTS } from "./spreadsheet.ts";
import { uploader } from "./upload.ts";
import { Editor, LINK, PRIMARY, SECONDARY, button, el, field, get, input, select, send, table } from "./ui.ts";

export interface Organization { id: string; name: string }
export interface ManagedTeam { id: string; organization_id: string; organization: string; name: string; activity: string; cc_emails: string; volunteers: number; entries: number }
export const getTeams = () => get<{ organizations: Organization[]; teams: ManagedTeam[] }>("teams");

function textInput(value = ""): HTMLInputElement {
  const node = input("text");
  node.value = value;
  node.maxLength = 200;
  node.required = true;
  node.autocomplete = "off";
  return node;
}

/** onChange runs after every save, so other lists of teams can be updated. */
export async function showTeams(root: HTMLElement, onChange: () => void): Promise<void> {
  let organizations: Organization[] = [];
  let teams: ManagedTeam[] = [];
  const editor = new Editor();
  const list = el("div");

  const load = async () => {
    ({ organizations, teams } = await getTeams());
    draw();
  };
  const done = async (text: string) => {
    editor.close();
    await load();
    onChange();
    editor.message.textContent = text;
  };

  function editOrganization(organization: Organization | null): void {
    const name = textInput(organization?.name);
    editor.form(organization ? `Edit ${organization.name}` : "Add an organization", [field("Organization name", name)], async () => {
      await send(organization ? "PUT" : "POST", organization ? `organizations/${organization.id}` : "organizations", { name: name.value });
      await done(`Saved ${name.value.trim()}.`);
    }, organization ? {
      warning: `Delete ${organization.name}? This only works if it has no teams.`,
      run: async () => { await send("DELETE", `organizations/${organization.id}`); await done(`Deleted ${organization.name}.`); },
    } : undefined);
  }

  function editTeam(team: ManagedTeam | null, organizationId = ""): void {
    const organization = select("Choose…", organizations.map((o) => [o.id, o.name]));
    organization.required = true;
    organization.value = team?.organization_id ?? organizationId;
    const name = textInput(team?.name);
    const activity = textInput(team?.activity);
    const activities = el("datalist", "", ...[...new Set(teams.map((t) => t.activity))].sort().map((value) => new Option(value, value)));
    activities.id = "portal-activities";
    activity.setAttribute("list", activities.id);
    const copied = input("text");
    copied.value = team?.cc_emails ?? "";
    copied.maxLength = 1000;
    copied.autocomplete = "off";
    copied.placeholder = "teacher@example.org, coordinator@example.org";
    editor.form(team ? `Edit ${team.name}` : "Add a team", [
      field("Team name", name), field("Organization", organization), field("Activity", activity), activities,
      field("Class teachers and others to copy on emails", copied),
      el("p", "text-sm text-gray-600 sm:col-span-2 lg:col-span-3", team
        ? "If you change the team name, also rename its tab in the Google Sheet. Until then, new syncs count its hours without a team."
        : "Use the same name as the team's tab in the Google Sheet. Capitals, spaces and hyphens do not matter."),
    ], async () => {
      await send(team ? "PUT" : "POST", team ? `teams/${team.id}` : "teams", { name: name.value, organization_id: organization.value, activity: activity.value, cc_emails: copied.value });
      await done(`Saved ${name.value.trim()}.`);
    }, team ? {
      warning: `Delete ${team.name}? This only works if it has no volunteers or hours.`,
      run: async () => { await send("DELETE", `teams/${team.id}`); await done(`Deleted ${team.name}.`); },
    } : undefined);
  }

  function draw(): void {
    list.replaceChildren(...organizations.map((o) => el("section", "border-t border-gray-200 pt-4",
      el("div", "flex flex-wrap items-baseline gap-4 px-4 pb-2", el("h2", "text-lg font-semibold text-gray-900", o.name),
        button("Edit organization", `text-sm ${LINK}`, () => editOrganization(o)), button("Add a team here", `text-sm ${LINK}`, () => editTeam(null, o.id))),
      table(["Team", "Activity", "Copied on emails", "Volunteers", "Hour entries"], teams.filter((t) => t.organization_id === o.id).map((t) => [
        button(t.name, LINK, () => editTeam(t)), t.activity, t.cc_emails || "–", String(t.volunteers), t.entries.toLocaleString()]), [3, 4], "No teams yet."))));
    if (!organizations.length) list.replaceChildren(el("p", "p-6 text-gray-600", "Start by adding an organization, then its teams."));
  }

  const picker = uploader(editor, CONTACTS, "teams/upload", (n) => `${n} ${n === 1 ? "team" : "teams"}`, done);
  await load();
  root.replaceChildren(
    el("p", "px-4 pt-4 text-sm text-gray-700", "Only these organizations and teams are accepted in volunteer uploads and matched to tabs in the hour logs."),
    el("div", "flex flex-wrap gap-3 p-4", button("Add a team", PRIMARY, () => editTeam(null)), button("Add an organization", SECONDARY, () => editOrganization(null)),
      button("Upload teacher emails", SECONDARY, () => picker.click()), picker),
    editor.message, editor.panel, list);
}
