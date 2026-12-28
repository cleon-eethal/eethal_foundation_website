/** Send certificates to everyone who matches the filters, after checking each volunteer's. */

import { designLibrary } from "./certificate-image.ts";
import { emailedBefore, localTime, sendMail, type Preview } from "./email.ts";
import { byActivity, hoursWithoutTeam, makePapers, type Attachment, type Work } from "./papers.ts";
import { LINK, PRIMARY, SECONDARY, button, download, el, field, get, hours, input } from "./ui.ts";

interface Person { id: string; name: string }
interface Item { person: Person; mail: Preview; files: Attachment[]; tick: HTMLInputElement; result: HTMLElement; key: string }

/** Gmail slows down or refuses accounts that send many emails at once. */
const SECONDS_APART = 10;
/** What was ticked as checked, so that visiting another page does not lose it. New hours or addresses need checking again. */
const checked = new Set<string>();

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const pause = (seconds: number) => new Promise((resolve) => { setTimeout(resolve, seconds * 1000); });

export function groupPage(people: Person[], from: string, to: string, openPerson: (person: Person) => void): HTMLElement {
  const root = el("div", "p-4");
  const summary = el("p", "text-sm text-gray-700", `Preparing 0 of ${count(people.length, "volunteer")}…`);
  summary.setAttribute("role", "status");
  const wording = el("div");
  const list = el("div", "mt-4 space-y-6");
  const status = el("p", "text-sm text-gray-800");
  status.setAttribute("role", "status");
  const actions = el("div", "flex flex-wrap items-center gap-3");
  const bar = el("div", "sticky bottom-0 -mx-4 -mb-4 mt-6 flex flex-wrap items-center justify-between gap-3 rounded-b-lg border-t border-gray-300 bg-white px-4 py-3", status, actions);
  root.append(
    el("h2", "text-lg font-semibold text-gray-900", "Send certificates"),
    el("p", "mt-1 text-sm text-gray-600", "The filters choose who is listed. Each volunteer gets everything they did in the period, including for other teams and activities. Look at each one, then tick it. Only ticked volunteers are emailed."),
    el("div", "mt-3", summary), wording, list, bar);

  const items: Item[] = [];
  const subject = input("text");
  const body = document.createElement("textarea");
  let ready = false;
  let sending = false;
  let stop = false;
  const chosen = () => items.filter((item) => item.tick.checked);

  function draw(message = ""): void {
    const ticked = chosen().length;
    const able = items.filter((item) => !item.tick.disabled).length;
    status.textContent = message || (ready ? `${ticked} of ${able} checked` : "");
    if (!ready) return;
    const { testOnly = true, sender = null } = items[0]?.mail ?? {};
    if (!sender) return actions.replaceChildren(el("span", "text-sm text-gray-700", "Connect a Gmail account under Manage > Email to send these."));
    const ask = (test: boolean) => () => {
      const picked = chosen();
      const emails = count(picked.length, "email");
      const wait = Math.ceil(((picked.length - 1) * SECONDS_APART) / 60);
      status.textContent = test ? `Send ${emails} as tests, only to ${items[0].mail.tester}?` : `Send ${emails} to ${count(picked.length, "volunteer")} and their parents, copying their teachers?`;
      if (wait) status.textContent += ` This takes about ${count(wait, "minute")}.`;
      actions.replaceChildren(button("Yes, send", PRIMARY, () => void send(picked, test)), button("Cancel", SECONDARY, () => draw()));
    };
    const tests = button(`Send ${ticked || ""} as tests to me…`.replace("  ", " "), SECONDARY, ask(true));
    const real = button(ticked ? `Send to ${count(ticked, "volunteer")}…` : "Send…", PRIMARY, ask(false));
    tests.disabled = !ticked;
    real.disabled = !ticked || testOnly;
    actions.replaceChildren(...(testOnly ? [el("span", "text-sm text-gray-600", "This development copy can only send tests.")] : []), tests, real);
  }

  async function send(picked: Item[], test: boolean): Promise<void> {
    sending = true;
    stop = false;
    const controls = [subject, body, ...items.map((item) => item.tick)];
    const were = controls.map((node) => node.disabled);
    for (const node of controls) node.disabled = true;
    actions.replaceChildren(button("Stop", SECONDARY, () => { stop = true; status.textContent = "Stopping…"; }));
    const leaving = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener("beforeunload", leaving);
    let done = 0;
    let problem = "";
    for (const item of picked) {
      if (done) for (let left = SECONDS_APART; left > 0 && !stop && root.isConnected; left--) {
        status.textContent = `Sent ${done} of ${picked.length}. Next in ${left}. Keep this page open.`;
        await pause(1);
      }
      if (stop || !root.isConnected) break; // moving to another page stops it too
      status.textContent = `Sending ${done + 1} of ${picked.length}: ${item.person.name}. Keep this page open.`;
      try {
        await sendMail({ person: item.person.id, from, to, test, again: false, recipients: item.mail.recipients, copied: item.mail.copied, subject: subject.value, body: body.value }, item.files);
        done++;
        item.result.replaceChildren(el("span", "font-medium text-green-800", test ? "Test sent to you" : "Sent"));
        if (!test) finished(item);
      } catch (reason) {
        // Most problems, such as a disconnected account, would affect everyone after this too.
        problem = `${item.person.name}: ${(reason as Error).message}`;
        item.result.replaceChildren(el("span", "font-medium text-red-700", (reason as Error).message));
        item.tick.checked = false;
        checked.delete(item.key);
        break;
      }
    }
    removeEventListener("beforeunload", leaving);
    controls.forEach((node, i) => { node.disabled = were[i] || (node instanceof HTMLInputElement && node.dataset.sent === "yes"); });
    sending = false;
    const left = picked.length - done;
    draw(`${count(done, test ? "test" : "email")} sent${left ? `, ${left} not sent` : ""}.${problem ? ` Stopped at ${problem}` : ""}`);
  }

  /** Nobody is emailed twice from here. */
  function finished(item: Item): void {
    item.tick.checked = false;
    item.tick.disabled = true;
    item.tick.dataset.sent = "yes";
    checked.delete(item.key);
  }

  async function add(person: Person, design: ReturnType<typeof designLibrary>, issues: string[]): Promise<void> {
    const card = el("article", "rounded-lg border border-gray-300 p-4", el("p", "text-sm text-gray-600", `Preparing ${person.name}…`));
    list.append(card);
    try {
      const [{ name, entries }, mail] = await Promise.all([
        get<{ name: string; entries: Work[] }>("person", { person: person.id, from, to }), get<Preview>("mail/preview", { person: person.id, from, to })]);
      const papers = makePapers(name, entries, design);
      const files = await papers.files.catch(() => null);
      const before = emailedBefore(mail);
      const found = issues.filter((message) => message.toLowerCase().includes(name.toLowerCase())).length;
      const blocked = !files ? "Not ready: a certificate or the report could not be made."
        : before ? `Already emailed on ${localTime(before.created_at)}. To send another, open this volunteer.`
        : !mail.recipients.length ? (mail.listed ? "No email address is listed for this volunteer or a parent." : "Not in the volunteer info, so there is no email address.") : "";
      const lost = hoursWithoutTeam(entries);
      const notes = [
        ...(found ? [`${count(found, "item")} under To fix may affect these hours.`] : []),
        ...(lost ? [`${hours(lost)} hours have no valid team.`] : []),
        ...(mail.withoutTeachers.length ? [`Nobody is listed to copy for ${mail.withoutTeachers.join(", ")}.`] : []),
      ];
      const key = JSON.stringify([person.id, from, to, entries, mail.recipients, mail.copied]);
      const tick = input("checkbox");
      tick.className = "h-5 w-5 rounded border-gray-400 text-eethal-600";
      tick.disabled = Boolean(blocked);
      tick.checked = !blocked && checked.has(key);
      tick.addEventListener("change", () => {
        if (tick.checked) checked.add(key); else checked.delete(key);
        draw();
      });
      const result = el("span", "text-sm");
      const report = button("Open report (PDF)", `text-sm ${LINK}`, async () => {
        const { blob, name: file } = await papers.report();
        const address = URL.createObjectURL(blob);
        if (!open(address, "_blank")) download(blob, file);
        setTimeout(() => URL.revokeObjectURL(address), 60_000);
      });
      report.classList.toggle("hidden", !files);
      card.replaceChildren(
        el("div", "flex flex-wrap items-center justify-between gap-3",
          el("div", "", button(name, `text-lg ${LINK}`, () => openPerson(person)), el("span", "ml-3 text-sm text-gray-700", byActivity(entries).map((a) => `${a.activity}: ${hours(a.minutes)} hours`).join(" · "))),
          el("div", "flex items-center gap-4", result, report, el("label", `flex items-center gap-2 text-sm font-medium ${blocked ? "text-gray-400" : "text-gray-900"}`, tick, "Checked"))),
        el("p", "mt-1 break-words text-sm text-gray-700", `To: ${mail.recipients.join(", ") || "–"}`),
        el("p", "break-words text-sm text-gray-700", `Copied: ${mail.copied.join(", ") || "–"}`),
        ...(blocked ? [el("p", "mt-2 rounded-md border border-gray-300 bg-gray-100 px-3 py-2 text-sm text-gray-800", blocked)] : []),
        ...(notes.length ? [el("p", "mt-2 rounded-md border border-amber-500 bg-amber-50 px-3 py-2 text-sm text-amber-900", notes.join(" "))] : []),
        el("div", "mt-3 grid gap-6 md:grid-cols-2", ...papers.cards));
      items.push({ person: { id: person.id, name }, mail, files: files ?? [], tick, result, key });
    } catch (reason) {
      card.replaceChildren(el("p", "text-sm text-red-700", `${person.name}: ${(reason as Error).message}`));
    }
  }

  async function prepare(): Promise<void> {
    const [{ settings }, { issues }] = await Promise.all([get<{ settings: { subject: string; body: string } }>("mail"), get<{ issues: { message: string }[] }>("issues", { from, to })]);
    subject.value = settings.subject;
    subject.maxLength = 200;
    body.value = settings.body;
    body.rows = 16;
    body.maxLength = 5000;
    wording.replaceChildren(el("details", "mt-3 rounded-lg border border-gray-300 p-4", el("summary", "cursor-pointer text-sm font-medium text-gray-900", "Read or change the message for these emails"),
      el("div", "mt-3 max-w-3xl space-y-3", field("Subject", subject), field("Message", body),
        el("p", "text-sm text-gray-600", "{name}, {programs} and {period} are filled in for each volunteer. Changes here are for these emails only. To change one person's message, click their name."))));
    const design = designLibrary();
    // One at a time, so a long list does not strain the browser or the server.
    for (const [index, person] of people.entries()) {
      if (!root.isConnected) return;
      summary.textContent = `Preparing ${index + 1} of ${count(people.length, "volunteer")}…`;
      await add(person, design, issues.map((i) => i.message));
    }
    ready = true;
    const able = items.filter((item) => !item.tick.disabled).length;
    summary.textContent = `${count(people.length, "volunteer")}: ${able} can be emailed${people.length > able ? `, ${people.length - able} cannot (see why below)` : ""}.`;
    if (!sending) draw();
  }

  // Starts once the page is on screen; it stops as soon as it is not.
  setTimeout(() => prepare().catch((reason: Error) => { summary.replaceChildren(el("span", "text-red-700", reason.message)); }));
  return root;
}
