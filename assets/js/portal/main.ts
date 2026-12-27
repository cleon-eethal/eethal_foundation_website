/** Read-only view of volunteer hours. Text is always set as text, never as HTML. */

interface Sums { entries: number; minutes: number | null; first: string | null; last: string | null }
interface Team { id: string; organization: string; name: string; activity: string }
interface PersonRow extends Sums { id: string; name: string; teams: string }
interface TeamRow extends Sums, Team { people: number }
interface Report { totals: Sums & { people: number; teams: number }; people: PersonRow[]; teams: TeamRow[] }
interface Entry {
  origin: string; date: string; person_id: string; name: string; organization: string; team: string; activity: string;
  minutes: number; corrected: number; needs_review: number; source: string | null; tab: string | null; cell: string | null;
}
type View = "people" | "teams" | "entries";
type Child = Node | string;

const root = document.getElementById("portal")!;
const status = document.getElementById("portal-status")!;
const state = { view: "people" as View, person: null as { id: string; name: string } | null, page: 0 };
let latest = 0;

function el(tag: string, className = "", ...children: Child[]): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
}

function button(label: string, className: string, onClick: () => void): HTMLElement {
  const node = el("button", className, label);
  node.setAttribute("type", "button");
  node.addEventListener("click", onClick);
  return node;
}

const hours = (minutes: number | null) => ((minutes ?? 0) / 60).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
  const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value));
  const response = await fetch(`/api/${path}?${query}`);
  const body = await response.json().catch(() => ({ error: "No answer from the server" }));
  if (!response.ok) throw new Error(body.error);
  return body as T;
}

function field(label: string, input: HTMLElement): HTMLElement {
  input.className = "mt-1 block w-full rounded-md border-gray-300 text-sm";
  return el("label", "text-sm font-medium text-gray-700", label, input);
}

function input(type: string): HTMLInputElement {
  const node = document.createElement("input");
  node.type = type;
  return node;
}

function select(all: string, choices: [string, string][]): HTMLSelectElement {
  const node = document.createElement("select");
  node.append(new Option(all, ""), ...choices.map(([value, label]) => new Option(label, value)));
  return node;
}

function table(headers: string[], rows: Child[][], numeric: number[]): HTMLElement {
  const align = (column: number) => (numeric.includes(column) ? "text-right tabular-nums" : "text-left");
  if (!rows.length) return el("p", "p-6 text-gray-600", "No hours match these filters.");
  return el("div", "overflow-x-auto", el("table", "min-w-full text-sm",
    el("thead", "bg-eethal-50 text-gray-700", el("tr", "", ...headers.map((h, i) => el("th", `px-3 py-2 font-semibold ${align(i)}`, h)))),
    el("tbody", "divide-y divide-gray-200", ...rows.map((row) => el("tr", "", ...row.map((cell, i) => el("td", `px-3 py-2 ${align(i)}`, cell)))))));
}

async function start(): Promise<void> {
  const { teams, lastSync } = await get<{ teams: Team[]; lastSync: string | null }>("options");
  status.textContent = lastSync ? `Last sync: ${new Date(lastSync.replace(" ", "T") + "Z").toLocaleString()}` : "No hours have been synced yet.";

  const search = input("search");
  const team = select("All teams", teams.map((t) => [t.id, `${t.organization} / ${t.name}`]));
  const activity = select("All activities", [...new Set(teams.map((t) => t.activity))].sort().map((a) => [a, a]));
  const from = input("date");
  const to = input("date");
  const cards = el("div", "mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4");
  const tabs = el("div", "mt-6 flex flex-wrap items-center gap-2");
  const results = el("div", "mt-3 rounded-lg bg-white shadow");

  const show = (view: View, person: typeof state.person = null) => {
    Object.assign(state, { view, person, page: 0 });
    void refresh();
  };

  async function refresh(): Promise<void> {
    const request = ++latest;
    const params = { q: search.value, team: team.value, activity: activity.value, from: from.value, to: to.value, person: state.person?.id ?? "" };
    try {
      const [report, list] = await Promise.all([
        get<Report>("report", params),
        state.view === "entries" ? get<{ entries: Entry[]; more: boolean }>("entries", { ...params, page: String(state.page) }) : null,
      ]);
      if (request !== latest) return; // a newer filter change is on its way

      const { totals } = report;
      const card = (label: string, value: string) => el("div", "rounded-lg bg-white p-4 shadow", el("div", "text-2xl font-bold text-eethal-600", value), el("div", "text-sm text-gray-600", label));
      cards.replaceChildren(card("Hours", hours(totals.minutes)), card("Entries", totals.entries.toLocaleString()), card("Volunteers", String(totals.people)), card("Teams", String(totals.teams)));

      const tab = (label: string, view: View) => {
        const node = button(label, `rounded-md px-4 py-2 text-sm font-medium ${state.view === view ? "bg-eethal-600 text-white" : "bg-white text-gray-700 shadow"}`, () => show(view));
        node.setAttribute("aria-pressed", String(state.view === view));
        return node;
      };
      tabs.replaceChildren(tab("Volunteers", "people"), tab("Teams", "teams"), tab("Entries", "entries"));
      if (state.person) tabs.append(button(`${state.person.name} ✕`, "rounded-full bg-eethal-100 px-3 py-1 text-sm text-eethal-600", () => show("entries")));

      const link = "text-left font-medium text-eethal-600 hover:underline";
      if (state.view === "people") {
        results.replaceChildren(table(["Name", "Teams", "Entries", "Hours", "First", "Last"], report.people.map((p) => [
          button(p.name, link, () => show("entries", p)), p.teams.split(",").join(", "), String(p.entries), hours(p.minutes), p.first ?? "", p.last ?? ""]), [2, 3]));
      } else if (state.view === "teams") {
        results.replaceChildren(table(["Organization", "Team", "Activity", "Volunteers", "Entries", "Hours", "First", "Last"], report.teams.map((t) => [
          t.organization, button(t.name, link, () => { team.value = t.id; show("entries"); }), t.activity, String(t.people), String(t.entries), hours(t.minutes), t.first ?? "", t.last ?? ""]), [3, 4, 5]));
      } else if (list) {
        results.replaceChildren(table(["Date", "Name", "Team", "Activity", "Minutes", "Where it came from"], list.entries.map((e) => [
          e.date, button(e.name, link, () => show("entries", { id: e.person_id, name: e.name })), `${e.organization} / ${e.team}`, e.activity, String(e.minutes),
          (e.origin === "manual" ? "Added in portal" : `${e.source} / ${e.tab} ${e.cell}`) + (e.corrected ? " (corrected)" : "") + (e.needs_review ? " (needs review)" : "")]), [4]));
        if (state.page || list.more) {
          const move = (step: number) => { state.page += step; void refresh(); };
          const pager = el("div", "flex items-center gap-4 p-3 text-sm");
          if (state.page) pager.append(button("← Newer", link, () => move(-1)));
          pager.append(`Page ${state.page + 1}`);
          if (list.more) pager.append(button("Older →", link, () => move(1)));
          results.append(pager);
        }
      }
    } catch (error) {
      if (request === latest) results.replaceChildren(el("p", "p-6 text-red-700", (error as Error).message));
    }
  }

  const filters = el("form", "mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-5",
    field("Find a volunteer", search), field("Team", team), field("Activity", activity), field("From", from), field("To", to));
  filters.addEventListener("submit", (event) => event.preventDefault());
  let timer = 0;
  filters.addEventListener("input", () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => { state.page = 0; void refresh(); }, 200);
  });
  root.append(filters, cards, tabs, results);
  await refresh();
}

start().catch((error: Error) => { status.textContent = error.message; });

export {};
