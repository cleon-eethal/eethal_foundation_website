/** One volunteer's report and certificates for a period, ready to download or email. */

import { designLibrary, drawCertificate, toJpeg } from "./certificate-image.ts";
import { byActivity, earned, fileName, monthYear, type Work } from "./certificates.ts";
import { emailPanel, type Attachment } from "./email.ts";
import { reportPdf } from "./report-pdf.ts";
import { LINK, PRIMARY, SECONDARY, button, download, el, get, hours } from "./ui.ts";

export async function personPage(person: { id: string; name: string }, from: string, to: string, issues: number, showIssues: () => void): Promise<HTMLElement> {
  const { name, entries } = await get<{ name: string; entries: Work[] }>("person", { person: person.id, from, to });
  const page = el("div", "p-4");
  if (!entries.length) {
    page.append(el("p", "p-2 text-gray-600", `${name} has no hours in this period. Choose another one above.`));
    return page;
  }
  const today = new Date();
  const awarded = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-01`;
  const certificates = earned(entries);
  const activities = byActivity(entries);
  const lost = entries.filter((e) => !e.activity).reduce((sum, e) => sum + e.minutes, 0);
  const error = el("p", "mt-2 text-sm text-red-700");
  error.setAttribute("role", "alert");

  const makeReport = async (): Promise<Attachment> => ({ name: `${fileName(name, "volunteer report")}.pdf`, blob: reportPdf(name, entries, today).toBlob() });
  const report = button("Download report (PDF)", PRIMARY, () => {
    error.textContent = "";
    makeReport().then(({ blob, name }) => download(blob, name), (reason: Error) => { error.textContent = reason.message; });
  });
  const warning = (...children: (Node | string)[]) => el("p", "mt-3 rounded-md border border-amber-500 bg-amber-50 px-3 py-2 text-sm text-amber-900", ...children);
  page.append(
    el("h2", "text-xl font-semibold text-gray-900", name),
    el("p", "mt-1 text-sm text-gray-700", activities.map((a) => `${a.activity}: ${hours(a.minutes)} hours`).join(" · ")),
    el("p", "mt-1 text-sm text-gray-600", "Covers all their teams and activities in the chosen period."),
    ...(issues ? [warning(`${issues === 1 ? "1 item" : `${issues} items`} under To fix may affect these hours. `, button("See To fix", `underline ${LINK}`, showIssues))] : []),
    ...(lost ? [warning(`${hours(lost)} hours have no valid team, so they count in the total but not towards an activity.`)] : []),
    el("div", "mt-4", report), error);

  const design = designLibrary();
  const files: Promise<Attachment>[] = [makeReport()];
  const cards = certificates.map((certificate) => {
    const title = certificate.activity ?? "All activities";
    const box = el("div", "mt-2 flex items-center justify-center rounded border border-gray-200 bg-gray-50 text-sm text-gray-600", "Drawing…");
    box.style.aspectRatio = "2000 / 1414";
    const save = button("Download certificate", SECONDARY, () => {});
    save.disabled = true;
    files.push((async () => {
      try {
        const { image, key } = await design(certificate.activity);
        const canvas = await drawCertificate(image, key, name, certificate, awarded);
        canvas.className = "h-auto w-full rounded";
        canvas.setAttribute("role", "img");
        canvas.setAttribute("aria-label", `Certificate for ${name}, ${title}: ${(certificate.minutes / 60).toFixed(1)} hours from ${monthYear(certificate.first)} to ${monthYear(certificate.last)}`);
        box.replaceChildren(canvas);
        const file = { name: `${fileName(name, certificate.activity ?? "", "certificate")}.jpg`, blob: await toJpeg(canvas) };
        save.addEventListener("click", () => download(file.blob, file.name));
        save.disabled = false;
        return file;
      } catch (reason) {
        box.replaceChildren(el("p", "p-4 text-center", (reason as Error).message));
        throw reason; // an email must never leave without one
      }
    })());
    return el("section", "", el("h3", "text-sm font-semibold text-gray-900", `${title}: ${(certificate.minutes / 60).toFixed(1)} hours`), box, el("div", "mt-2", save));
  });
  page.append(el("h2", "mt-6 text-lg font-semibold text-gray-900", certificates.length === 1 ? "Certificate" : "Certificates"),
    el("div", "mt-2 grid gap-6 md:grid-cols-2", ...cards));
  const attachments = Promise.all(files);
  attachments.catch((reason: Error) => { error.textContent ||= reason.message; });
  page.append(await emailPanel(person.id, from, to, attachments));
  return page;
}
