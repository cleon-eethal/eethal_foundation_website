/** Volunteer hours, which are read-only, and the tabs that lead to everything else. */

import { ApiError, LINK, PRIMARY, button, el, field, get, hours, input, select, signOut, table, type Child } from "./ui.ts";
import { showAdmins } from "./admins.ts";
import { periodSize, type ChartRow } from "./chart-data.ts";
import { charts, hideTip } from "./charts.ts";
import { showDesigns } from "./designs.ts";
import { groupPage } from "./group.ts";
import { showMail } from "./mail.ts";
import { PERIODS, periodDates } from "./periods.ts";
import { personPage } from "./person.ts";
import { nextSort, sortRows, type Sort } from "./sort.ts";
import { showTeams } from "./teams.ts";
import { showTranslationSettings, showWorksheetMaker, showWorksheets } from "./translation.ts";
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
type View = "people" | "teams" | "entries" | "charts" | "issues" | "send" | "papers" | "info" | "manage" | "designs" | "mail" | "years" | "admins" | "worksheet" | "worksheets" | "translation";

/** A table column. The cell shows the value unless it says otherwise. */
interface Column<T> { id: string; title: string; value: (row: T) => string | number | null; cell?: (row: T) => Child; numeric?: boolean; largestFirst?: boolean }

const sumColumns: Column<Sums>[] = [
  { id: "entries", title: "Entries", value: (s) => s.entries, numeric: true },
  { id: "hours", title: "Hours", value: (s) => s.minutes, cell: (s) => hours(s.minutes), numeric: true },
  { id: "first", title: "First", value: (s) => s.first, largestFirst: true },
  { id: "last", title: "Last", value: (s) => s.last, largestFirst: true },
];

/** The parts of the portal, each with its own row of tabs. */
const SECTIONS: { title: string; tabs: [View, string][] }[] = [
  { title: "Volunteer Logs", tabs: [["people", "Volunteers"], ["teams", "Teams"], ["entries", "Entries"], ["charts", "Charts"], ["send", "Send certificates"], ["issues", "To fix"]] },
  { title: "Translation", tabs: [["worksheet", "New worksheet"], ["worksheets", "Worksheets made"]] },
  { title: "Manage", tabs: [["info", "Volunteer info"], ["manage", "Organizations & teams"], ["designs", "Certificates"], ["mail", "Email"], ["translation", "Translation"], ["years", "Years"], ["admins", "Admins"]] },
];
// "papers", one volunteer's report and certificates, is reached from their name and has no tab.
const sectionOf = (view: View) => SECTIONS.find(({ tabs }) => tabs.some(([name]) => name === view)) ?? SECTIONS[0];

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
const sorts: Record<"people" | "teams" | "entries", Sort> = {
  people: { column: "name", descending: false },
  teams: { column: "organization", descending: false },
  entries: { column: "date", descending: true },
};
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

const SIGN_IN_PROBLEMS: Record<string, string> = {
  denied: "That Google account is not on the list of admins. Try another account, or ask an admin to add it.",
  failed: "Sign-in did not finish. Please try again.",
  setup: "Google sign-in has not been set up on this site yet.",
};

function askToSignIn(): void {
  const problem = SIGN_IN_PROBLEMS[new URLSearchParams(location.search).get("signin") ?? ""];
  status.textContent = "This page is for EETHAL admins.";
  const link = el("a", `inline-block ${PRIMARY}`, "Sign in with Google") as HTMLAnchorElement;
  link.href = "/auth/login";
  root.replaceChildren(el("div", "mt-6 rounded-lg bg-white p-6 shadow", ...(problem ? [el("p", "mb-4 text-red-700", problem)] : []), link));
}

interface Options { teams: Team[]; lastSync: string | null; user: string; development: boolean; canSignOut: boolean }

async function start(): Promise<void> {
  const getOptions = () => get<Options>("options");
  const { teams, lastSync, user, development, canSignOut } = await getOptions();
  let gmail = new URLSearchParams(location.search).get("gmail") ?? ""; // back from connecting an account
  if (gmail) state.view = "mail";
  if (location.search) history.replaceState(null, "", location.pathname); // an old sign-in message
  if (development) {
    root.before(el("p", "mt-4 rounded-md border border-amber-500 bg-amber-100 px-4 py-2 text-sm font-medium text-amber-900",
      "Development copy on this laptop. Changes here do not reach the real portal."));
  }
  if (canSignOut) {
    const leave = button("Sign out", LINK, async () => {
      try {
        await signOut();
        location.reload();
      } catch (error) {
        leave.after(el("span", "ml-3 text-red-700", (error as Error).message));
      }
    });
    root.before(el("p", "mt-1 text-sm text-gray-600", `Signed in as ${user} · `, leave));
  }
  status.textContent = lastSync ? `Last sync: ${new Date(lastSync.replace(" ", "T") + "Z").toLocaleString()}` : "No hours have been synced yet.";

  const search = input("search");
  const team = select("All teams", []);
  const activity = select("All activities", []);
  const fill = (node: HTMLSelectElement, choices: [string, string][]) => {
    const chosen = node.value;
    node.replaceChildren(node.options[0], ...choices.map(([value, label]) => new Option(label, value)));
    node.value = choices.some(([value]) => value === chosen) ? chosen : "";
  };
  let organizations: string[] = [];
  const fillTeams = (list: Team[]) => {
    organizations = [...new Set(list.map((t) => t.organization))];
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
    gmail = "";
    Object.assign(state, { view, person, page: 0 });
    void refresh();
  };

  /** A table that sorts when a column title is clicked. The choice stays while filters and tabs change. */
  function sortedTable<T>(view: keyof typeof sorts, rows: T[], columns: Column<T>[], alreadySorted = false): HTMLElement {
    const sort = sorts[view];
    const at = columns.findIndex(({ id }) => id === sort.column);
    const headers = columns.map(({ id, title, numeric, largestFirst }, i) => {
      const arrow = el("span", i === at ? "" : "invisible", sort.descending ? " ▼" : " ▲");
      arrow.setAttribute("aria-hidden", "true");
      const node = button(title, "whitespace-nowrap font-semibold hover:text-eethal-600", async () => {
        sorts[view] = nextSort(sorts[view], id, Boolean(numeric || largestFirst));
        state.page = 0;
        await refresh();
        results.querySelector<HTMLElement>("[aria-sort] button")?.focus(); // the table was redrawn
      });
      node.append(arrow);
      return node;
    });
    const sorted = alreadySorted ? rows : sortRows(rows, columns[at].value, sort.descending);
    return table(headers, sorted.map((row) => columns.map(({ value, cell }) => (cell ? cell(row) : String(value(row) ?? "")))),
      columns.flatMap(({ numeric }, i) => (numeric ? [i] : [])), undefined, { column: at, descending: sort.descending });
  }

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
    hideTip();
    const managing = sectionOf(state.view) !== SECTIONS[0];
    for (const part of [filters, cards, status]) part.classList.toggle("hidden", managing); // they are about hours
    if (managing) {
      drawTabs();
      const page = el("div");
      results.replaceChildren(page);
      try {
        await (state.view === "info" ? showVolunteers(page) : state.view === "years" ? showYears(page) : state.view === "designs" ? showDesigns(page) : state.view === "mail" ? showMail(page, gmail) : state.view === "admins" ? showAdmins(page, user)
          : state.view === "worksheet" ? showWorksheetMaker(page) : state.view === "worksheets" ? showWorksheets(page) : state.view === "translation" ? showTranslationSettings(page) : showTeams(page, () => void loadTeams()));
      } catch (error) {
        page.replaceChildren(el("p", "p-6 text-red-700", (error as Error).message));
      }
      return;
    }
    const person = state.person;
    // Certificates always cover everything in the period, so only the dates apply to them.
    const params: Record<string, string> = state.view === "papers" ? { from: from.value, to: to.value, person: person!.id } : { q: search.value, team: team.value, activity: activity.value, from: from.value, to: to.value, person: person?.id ?? "" };
    try {
      const [report, { issues }, list, chartRows] = await Promise.all([
        get<Report>("report", params),
        get<{ issues: Issue[] }>("issues", state.view === "papers" ? { from: from.value, to: to.value, q: person!.name } : params),
        state.view === "entries" ? get<{ entries: Entry[]; more: boolean }>("entries", { ...params, page: String(state.page), sort: sorts.entries.column, order: sorts.entries.descending ? "desc" : "asc" }) : null,
        state.view === "charts" ? get<{ rows: ChartRow[] }>("charts", { ...params, by: periodSize(from.value, to.value) }) : null,
      ]);
      const papers = state.view === "papers" && request === latest
        ? await personPage(person!, from.value, to.value, issues.length, () => { search.value = person!.name; team.value = activity.value = ""; show("issues"); }) : null;
      if (request !== latest) return; // a newer filter change is on its way

      const { totals } = report;
      const card = (label: string, value: string) => el("div", "rounded-lg bg-white p-4 shadow", el("div", "text-2xl font-bold text-eethal-600", value), el("div", "text-sm text-gray-600", label));
      cards.replaceChildren(card("Hours", hours(totals.minutes)), card("Entries", totals.entries.toLocaleString()), card("Volunteers", String(totals.people)), card("Teams", String(totals.teams)));

      issueCount = issues.length;
      drawTabs();
      if (state.person) tabs.append(button(`${state.person.name} ✕`, "rounded-full bg-eethal-100 px-3 py-1 text-sm text-eethal-600", () => show("entries")),
        button("Report and certificates", `rounded-md px-4 py-2 text-sm font-medium ${state.view === "papers" ? "bg-eethal-600 text-white" : "border border-eethal-600 bg-white text-eethal-600"}`, () => show("papers", person)));

      if (papers) results.replaceChildren(papers);
      else if (state.view === "send") {
        results.replaceChildren(!search.value.trim() && !team.value && !activity.value ? el("p", "p-6 text-gray-700", "Choose a team or an activity above, and a period, to see the certificates to send.")
          : !report.people.length ? el("p", "p-6 text-gray-600", "No hours match these filters.")
          : groupPage(report.people, from.value, to.value, (p) => show("papers", p)));
      }
      else if (state.view === "people") {
        results.replaceChildren(sortedTable("people", report.people, [
          { id: "name", title: "Name", value: (p) => p.name, cell: (p) => button(p.name, LINK, () => show("entries", p)) },
          { id: "teams", title: "Teams", value: (p) => p.teams.split(",").sort().join(", ") },
          ...sumColumns,
        ]));
      } else if (state.view === "teams") {
        results.replaceChildren(sortedTable("teams", report.teams, [
          { id: "organization", title: "Organization", value: (t) => t.organization, cell: (t) => t.organization ?? "–" },
          { id: "team", title: "Team", value: (t) => t.name, cell: (t) => (t.id ? button(t.name, LINK, () => { team.value = t.id!; show("entries"); }) : "No valid team (see To fix)") },
          { id: "activity", title: "Activity", value: (t) => t.activity, cell: (t) => t.activity ?? "–" },
          { id: "people", title: "Volunteers", value: (t) => t.people, numeric: true },
          ...sumColumns,
        ]));
      } else if (state.view === "charts") {
        if (!chartRows) return;
        const choose = (node: HTMLSelectElement, value: string) => { node.value = value; void refresh(); };
        results.style.minHeight = `${results.offsetHeight}px`; // charts draw a moment later, and the page must not jump
        results.replaceChildren(charts({ rows: chartRows.rows, people: report.people, teams: report.teams, organizations,
          openPerson: (p) => show("entries", p), chooseTeam: (id) => choose(team, id), chooseActivity: (name) => choose(activity, name) }));
        requestAnimationFrame(() => requestAnimationFrame(() => { results.style.minHeight = ""; }));
      } else if (state.view === "issues") {
        results.replaceChildren(...issueList(issues));
      } else if (list) {
        // Entries come one page at a time, so the server sorts them.
        results.replaceChildren(sortedTable("entries", list.entries, [
          { id: "date", title: "Date", value: (e) => e.date, largestFirst: true },
          { id: "name", title: "Name", value: (e) => e.name, cell: (e) => button(e.name, LINK, () => show("entries", { id: e.person_id, name: e.name })) },
          { id: "team", title: "Team", value: (e) => (e.team ? `${e.organization} / ${e.team}` : "No valid team") },
          { id: "activity", title: "Activity", value: (e) => e.activity ?? "–" },
          { id: "minutes", title: "Minutes", value: (e) => e.minutes, numeric: true },
          { id: "source", title: "Where it came from", value: (e) => `${e.source} / ${e.tab} ${e.cell}` },
        ], true));
        if (state.page || list.more) {
          const move = (step: number) => { state.page += step; void refresh(); };
          const pager = el("div", "flex items-center gap-4 p-3 text-sm");
          if (state.page) pager.append(button("← Previous", LINK, () => move(-1)));
          pager.append(`Page ${state.page + 1}`);
          if (list.more) pager.append(button("Next →", LINK, () => move(1)));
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

start().catch((error: Error) => {
  if (error instanceof ApiError && error.status === 401) askToSignIn();
  else status.textContent = error.message;
});
