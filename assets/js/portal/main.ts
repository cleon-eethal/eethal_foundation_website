/** Volunteer hours, which are read-only, and the tabs that lead to everything else. */

import { LINK, button, el, field, get, hours, input, select, table } from "./ui.ts";
import { PERIODS, periodDates } from "./periods.ts";
import { showTeams } from "./teams.ts";
import { newTabLink, sheetAddress, showYears } from "./years.ts";
import { showVolunteers } from "./volunteers.ts";

interface Sums { entries: number; minutes: number | null; first: string | null; last: string | null }
interface Team { id: string; organization: string; name: string; activity: string }
interface PersonRow extends Sums { id: string; name: string; teams: string }
interface TeamRow extends Sums, Omit<Team, "id"> { id: string | null; people: number }  // id is null for hours without a valid team
interface Report { totals: Sums & { people: number; teams: number }; people: PersonRow[]; teams: TeamRow[] }
interface Entry {
  date: string; person_id: string; name: string; organization: string; team: string; activity: string;
  minutes: number; source: string; tab: string; cell: string;
}
interface Issue { kind: string; message: string; source: string; tab: string; cell: string; google_id: string | null }
type View = "people" | "teams" | "entries" | "issues" | "info" | "manage" | "years";

/** The two halves of the portal, each with its own row of tabs. */
const SECTIONS: { title: string; tabs: [View, string][] }[] = [
  { title: "Hours reports", tabs: [["people", "Volunteers"], ["teams", "Teams"], ["entries", "Entries"], ["issues", "To fix"]] },
  { title: "Manage", tabs: [["info", "Volunteer info"], ["manage", "Organizations & teams"], ["years", "Years"]] },
];
const sectionOf = (view: View) => SECTIONS.find(({ tabs }) => tabs.some(([name]) => name === view))!;

/** What each kind of issue means and what to do, most serious first. Kinds come from portal/sync/checks.py. */
const ISSUE_KINDS: [kind: string, title: string, advice: string][] = [
  ["not_counted", "Not counted", "These hours are missing from every report until the cell is fixed. Enter minutes as a plain number, such as 60."],
  ["log", "Logs that were not found", "These hours are kept as they were last read, and no longer updated. Move the log back into the year's folder, or turn that year off under Manage > Years."],
  ["double", "Possibly counted twice", "If it is a repeat, clear one of them. If there really were two sessions, leave it."],
  ["name", "Names to check", "Use one spelling everywhere, so a student's hours stay together. Correct the log, or the volunteer info under Manage, whichever is wrong."],
  ["minutes", "Unusual minutes", "Check for a typing mistake. If the number is right, leave it."],
  ["date", "Unusual dates", "Check for a mistyped date. If the class was moved to that day, leave it."],
  ["text", "Text read as minutes", "Counted here, but not by the total in the sheet. Replace the text with a plain number."],
  ["total", "Totals that do not match", "Hours here are right. The total formula in row 1 of the sheet needs to cover every row, starting at row 3."],
  ["team", "Teams to check", "These hours are counted, but without a team. Rename the tab to match a team, or add the team under Manage."],
];

const root = document.getElementById("portal")!;
const status = document.getElementById("portal-status")!;
const state = { view: "people" as View, person: null as { id: string; name: string } | null, page: 0 };
let latest = 0;
let issueCount = 0;

function issueList(issues: Issue[]): HTMLElement[] {
  if (!issues.length) return [el("p", "p-6 text-gray-600", "Nothing to fix for these filters.")];
  const known = new Set(ISSUE_KINDS.map(([kind]) => kind));
  const kinds = [...ISSUE_KINDS, ...issues.filter((i) => !known.has(i.kind)).slice(0, 1).map(() => ["", "Other", ""] as [string, string, string])];
  return [
    el("p", "p-4 text-sm text-gray-700", "Correct hours in the Google Sheet, not here. Fixed items disappear after the next sync."),
    ...kinds.flatMap(([kind, title, advice]) => {
      const found = issues.filter((i) => (kind ? i.kind === kind : !known.has(i.kind)));
      return found.length ? [el("section", "border-t border-gray-200 pt-4",
        el("h2", "px-4 text-lg font-semibold text-gray-900", `${title} (${found.length})`),
        el("p", "px-4 pb-3 text-sm text-gray-600", advice),
        table(["Workbook", "Tab", "Cell", "What to check"], found.map((i) => [i.google_id ? newTabLink(i.source, sheetAddress(i.google_id)) : i.source, i.tab, i.cell, i.message])))] : [];
    }),
  ];
}

async function start(): Promise<void> {
  const getOptions = () => get<{ teams: Team[]; lastSync: string | null }>("options");
  const { teams, lastSync } = await getOptions();
  status.textContent = lastSync ? `Last sync: ${new Date(lastSync.replace(" ", "T") + "Z").toLocaleString()}` : "No hours have been synced yet.";

  const search = input("search");
  const team = select("All teams", []);
  const activity = select("All activities", []);
  const fill = (node: HTMLSelectElement, choices: [string, string][]) => {
    const chosen = node.value;
    node.replaceChildren(node.options[0], ...choices.map(([value, label]) => new Option(label, value)));
    node.value = choices.some(([value]) => value === chosen) ? chosen : "";
  };
  const fillTeams = (list: Team[]) => {
    fill(team, list.map((t) => [t.id, `${t.organization} / ${t.name}`]));
    fill(activity, [...new Set(list.map((t) => t.activity))].sort().map((a) => [a, a]));
  };
  const loadTeams = async () => fillTeams((await getOptions()).teams);
  fillTeams(teams);
  const period = select("", PERIODS);
  period.options[0].remove(); // no blank choice
  period.value = "this-year";
  const from = input("date");
  const to = input("date");
  const customDates = [field("From", from), field("To", to)];
  const setPeriod = () => {
    const dates = periodDates(period.value);
    if (dates) [from.value, to.value] = [dates.from, dates.to]; // custom starts from the dates last shown
    for (const node of customDates) node.classList.toggle("hidden", Boolean(dates));
  };
  period.addEventListener("input", setPeriod);
  setPeriod();
  const sections = el("nav", "mt-6 flex gap-8 border-b border-gray-300");
  sections.setAttribute("aria-label", "Portal sections");
  const cards = el("div", "mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4");
  const tabs = el("div", "mt-6 flex flex-wrap items-center gap-2");
  const results = el("div", "mt-3 rounded-lg bg-white shadow");

  const show = (view: View, person: typeof state.person = null) => {
    Object.assign(state, { view, person, page: 0 });
    void refresh();
  };

  function drawTabs(): void {
    const current = sectionOf(state.view);
    sections.replaceChildren(...SECTIONS.map((section) => {
      const active = section === current;
      const node = button(section.title, `-mb-px border-b-2 px-1 pb-3 text-lg font-semibold ${active ? "border-eethal-600 text-eethal-600" : "border-transparent text-gray-600 hover:text-gray-900"}`,
        () => { if (!active) show(section.tabs[0][0]); });
      node.setAttribute("aria-pressed", String(active));
      return node;
    }));
    tabs.replaceChildren(...current.tabs.map(([view, title]) => {
      const active = state.view === view;
      const node = button(view === "issues" ? `${title} (${issueCount})` : title,
        `rounded-md px-4 py-2 text-sm font-medium ${active ? "bg-eethal-600 text-white" : "bg-white text-gray-700 shadow"}`, () => show(view));
      node.setAttribute("aria-pressed", String(active));
      return node;
    }));
  }

  async function refresh(): Promise<void> {
    const request = ++latest;
    const managing = sectionOf(state.view) === SECTIONS[1];
    for (const part of [filters, cards, status]) part.classList.toggle("hidden", managing); // they are about hours
    if (managing) {
      drawTabs();
      const page = el("div");
      results.replaceChildren(page);
      try {
        await (state.view === "info" ? showVolunteers(page) : state.view === "years" ? showYears(page) : showTeams(page, () => void loadTeams()));
      } catch (error) {
        page.replaceChildren(el("p", "p-6 text-red-700", (error as Error).message));
      }
      return;
    }
    const params = { q: search.value, team: team.value, activity: activity.value, from: from.value, to: to.value, person: state.person?.id ?? "" };
    try {
      const [report, { issues }, list] = await Promise.all([
        get<Report>("report", params),
        get<{ issues: Issue[] }>("issues", params),
        state.view === "entries" ? get<{ entries: Entry[]; more: boolean }>("entries", { ...params, page: String(state.page) }) : null,
      ]);
      if (request !== latest) return; // a newer filter change is on its way

      const { totals } = report;
      const card = (label: string, value: string) => el("div", "rounded-lg bg-white p-4 shadow", el("div", "text-2xl font-bold text-eethal-600", value), el("div", "text-sm text-gray-600", label));
      cards.replaceChildren(card("Hours", hours(totals.minutes)), card("Entries", totals.entries.toLocaleString()), card("Volunteers", String(totals.people)), card("Teams", String(totals.teams)));

      issueCount = issues.length;
      drawTabs();
      if (state.person) tabs.append(button(`${state.person.name} ✕`, "rounded-full bg-eethal-100 px-3 py-1 text-sm text-eethal-600", () => show("entries")));

      if (state.view === "people") {
        results.replaceChildren(table(["Name", "Teams", "Entries", "Hours", "First", "Last"], report.people.map((p) => [
          button(p.name, LINK, () => show("entries", p)), p.teams.split(",").join(", "), String(p.entries), hours(p.minutes), p.first ?? "", p.last ?? ""]), [2, 3]));
      } else if (state.view === "teams") {
        results.replaceChildren(table(["Organization", "Team", "Activity", "Volunteers", "Entries", "Hours", "First", "Last"], report.teams.map((t) => [
          t.organization ?? "–", t.id ? button(t.name, LINK, () => { team.value = t.id!; show("entries"); }) : "No valid team (see To fix)", t.activity ?? "–", String(t.people), String(t.entries), hours(t.minutes), t.first ?? "", t.last ?? ""]), [3, 4, 5]));
      } else if (state.view === "issues") {
        results.replaceChildren(...issueList(issues));
      } else if (list) {
        results.replaceChildren(table(["Date", "Name", "Team", "Activity", "Minutes", "Where it came from"], list.entries.map((e) => [
          e.date, button(e.name, LINK, () => show("entries", { id: e.person_id, name: e.name })), e.team ? `${e.organization} / ${e.team}` : "No valid team", e.activity ?? "–", String(e.minutes),
          `${e.source} / ${e.tab} ${e.cell}`]), [4]));
        if (state.page || list.more) {
          const move = (step: number) => { state.page += step; void refresh(); };
          const pager = el("div", "flex items-center gap-4 p-3 text-sm");
          if (state.page) pager.append(button("← Newer", LINK, () => move(-1)));
          pager.append(`Page ${state.page + 1}`);
          if (list.more) pager.append(button("Older →", LINK, () => move(1)));
          results.append(pager);
        }
      }
    } catch (error) {
      if (request === latest) results.replaceChildren(el("p", "p-6 text-red-700", (error as Error).message));
    }
  }

  const filters = el("form", "mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4",
    field("Find a volunteer", search), field("Team", team), field("Activity", activity), field("Period", period), ...customDates);
  filters.addEventListener("submit", (event) => event.preventDefault());
  let timer = 0;
  filters.addEventListener("input", () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => { state.page = 0; void refresh(); }, 200);
  });
  root.append(sections, filters, cards, tabs, results);
  await refresh();
}

start().catch((error: Error) => { status.textContent = error.message; });
