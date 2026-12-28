/** Makes a volunteer's report and certificates, and shows them exactly as they will be sent. */

import { designLibrary, drawCertificate, toJpeg } from "./certificate-image.ts";
import { byActivity, earned, fileName, monthYear, type Work } from "./certificates.ts";
import { reportPdf } from "./report-pdf.ts";
import { SECONDARY, button, download, el } from "./ui.ts";

export interface Attachment { name: string; blob: Blob }
export type Designs = ReturnType<typeof designLibrary>;
export interface Papers {
  report: () => Promise<Attachment>;
  /** One for each certificate: a title, the picture and a download button. */
  cards: HTMLElement[];
  /** The report and every certificate. Fails if any of them could not be made, so an email never leaves without one. */
  files: Promise<Attachment[]>;
}

/** Show a picture at full size. Escape, or a click anywhere, closes it. */
function enlarge(blob: Blob, description: string): void {
  const picture = document.createElement("img");
  picture.src = URL.createObjectURL(blob);
  picture.alt = description;
  picture.className = "max-h-[92vh] w-auto";
  const dialog = el("dialog", "max-w-[96vw] cursor-zoom-out bg-transparent p-0 backdrop:bg-black/70", picture) as HTMLDialogElement;
  dialog.setAttribute("aria-label", description);
  dialog.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { URL.revokeObjectURL(picture.src); dialog.remove(); });
  document.body.append(dialog);
  dialog.showModal();
}

export function makePapers(name: string, work: Work[], design: Designs): Papers {
  const today = new Date();
  const awarded = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-01`;
  const report = async (): Promise<Attachment> => ({ name: `${fileName(name, "volunteer report")}.pdf`, blob: reportPdf(name, work, today).toBlob() });
  const files: Promise<Attachment>[] = [report()];
  const cards = earned(work).map((certificate) => {
    const title = certificate.activity ?? "All activities";
    const total = `${(certificate.minutes / 60).toFixed(1)} hours`;
    const box = el("div", "mt-2 flex items-center justify-center rounded border border-gray-200 bg-gray-50 text-sm text-gray-600", "Drawing…");
    box.style.aspectRatio = "2000 / 1414";
    const save = button("Download certificate", SECONDARY, () => {});
    save.disabled = true;
    files.push((async () => {
      try {
        const { image, key } = await design(certificate.activity);
        const canvas = await drawCertificate(image, key, name, certificate, awarded);
        const file = { name: `${fileName(name, certificate.activity ?? "", "certificate")}.jpg`, blob: await toJpeg(canvas) };
        // Shown from the finished file, so what is seen is what is sent.
        const picture = document.createElement("img");
        picture.className = "h-auto w-full rounded";
        picture.alt = `Certificate for ${name}, ${title}: ${total} from ${monthYear(certificate.first)} to ${monthYear(certificate.last)}`;
        picture.src = URL.createObjectURL(file.blob);
        await picture.decode();
        URL.revokeObjectURL(picture.src);
        const open = button("", "block w-full cursor-zoom-in", () => enlarge(file.blob, picture.alt));
        open.title = "Show larger";
        open.append(picture);
        box.replaceChildren(open);
        save.addEventListener("click", () => download(file.blob, file.name));
        save.disabled = false;
        return file;
      } catch (reason) {
        box.replaceChildren(el("p", "p-4 text-center", (reason as Error).message));
        throw reason;
      }
    })());
    return el("section", "", el("h3", "text-sm font-semibold text-gray-900", `${title}: ${total}`), box, el("div", "mt-2", save));
  });
  const all = Promise.all(files);
  all.catch(() => {}); // whoever uses it shows the reason
  return { report, cards, files: all };
}

export const hoursWithoutTeam = (work: Work[]) => work.filter((w) => !w.activity).reduce((sum, w) => sum + w.minutes, 0);
export { byActivity, type Work };
