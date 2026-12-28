/** One volunteer's report and certificates for a period, ready to download or email. */

import { designLibrary } from "./certificate-image.ts";
import { emailPanel } from "./email.ts";
import { byActivity, hoursWithoutTeam, makePapers, type Work } from "./papers.ts";
import { LINK, PRIMARY, button, download, el, get, hours } from "./ui.ts";

export async function personPage(person: { id: string; name: string }, from: string, to: string, issues: number, showIssues: () => void): Promise<HTMLElement> {
  const { name, entries } = await get<{ name: string; entries: Work[] }>("person", { person: person.id, from, to });
  const page = el("div", "p-4");
  if (!entries.length) {
    page.append(el("p", "p-2 text-gray-600", `${name} has no hours in this period. Choose another one above.`));
    return page;
  }
  const papers = makePapers(name, entries, designLibrary());
  const activities = byActivity(entries);
  const lost = hoursWithoutTeam(entries);
  const error = el("p", "mt-2 text-sm text-red-700");
  error.setAttribute("role", "alert");

  const report = button("Download report (PDF)", PRIMARY, () => {
    error.textContent = "";
    papers.report().then(({ blob, name }) => download(blob, name), (reason: Error) => { error.textContent = reason.message; });
  });
  const warning = (...children: (Node | string)[]) => el("p", "mt-3 rounded-md border border-amber-500 bg-amber-50 px-3 py-2 text-sm text-amber-900", ...children);
  page.append(
    el("h2", "text-xl font-semibold text-gray-900", name),
    el("p", "mt-1 text-sm text-gray-700", activities.map((a) => `${a.activity}: ${hours(a.minutes)} hours`).join(" · ")),
    el("p", "mt-1 text-sm text-gray-600", "Covers all their teams and activities in the chosen period."),
    ...(issues ? [warning(`${issues === 1 ? "1 item" : `${issues} items`} under To fix may affect these hours. `, button("See To fix", `underline ${LINK}`, showIssues))] : []),
    ...(lost ? [warning(`${hours(lost)} hours have no valid team, so they count in the total but not towards an activity.`)] : []),
    el("div", "mt-4", report), error);

  page.append(el("h2", "mt-6 text-lg font-semibold text-gray-900", papers.cards.length === 1 ? "Certificate" : "Certificates"),
    el("div", "mt-2 grid gap-6 md:grid-cols-2", ...papers.cards));
  papers.files.catch((reason: Error) => { error.textContent ||= reason.message; });
  page.append(await emailPanel(person.id, from, to, papers.files));
  return page;
}
