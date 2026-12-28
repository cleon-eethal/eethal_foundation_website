/** Manage > Certificates: the blank certificates that names and hours are written on. */

import { HEIGHT, WIDTH, drawCertificate, readImage } from "./certificate-image.ts";
import { getTeams } from "./teams.ts";
import { Editor, PRIMARY, SECONDARY, button, el, get, input, send } from "./ui.ts";

interface Design { activity_key: string; updated_at: string; updated_by: string }
const MAX_IMAGE = 1_700_000; // a little under the limit in portal/src/designs.ts
const SAMPLE = { activity: null, minutes: 2550, first: "2025-01-01", last: "2025-12-01" };

export async function showDesigns(root: HTMLElement): Promise<void> {
  const editor = new Editor();
  const list = el("div", "grid gap-6 p-4 md:grid-cols-2");
  const { teams } = await getTeams();

  const sample = async (image: CanvasImageSource, key: string) => {
    const canvas = await drawCertificate(image, key, "Sample Volunteer", SAMPLE, SAMPLE.last);
    canvas.className = "h-auto w-full rounded border border-gray-200";
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", "Sample certificate");
    return canvas;
  };

  async function choose(key: string, title: string, file: File): Promise<void> {
    try {
      const address = URL.createObjectURL(file);
      const image = await readImage(address).catch(() => { throw new Error("Choose a PNG or JPEG image."); }).finally(() => URL.revokeObjectURL(address));
      if (Math.abs(image.naturalWidth / image.naturalHeight - WIDTH / HEIGHT) > 0.01) throw new Error(`The image must be the shape of a landscape A4 page, such as ${WIDTH} × ${HEIGHT}. This one is ${image.naturalWidth} × ${image.naturalHeight}.`);
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [WIDTH, HEIGHT];
      canvas.getContext("2d")!.drawImage(image, 0, 0, WIDTH, HEIGHT);
      const error = editor.errorLine();
      const save = button("Save this design", PRIMARY, () => void editor.attempt(save, error, async () => {
        const image = [0.9, 0.8, 0.6].map((quality) => canvas.toDataURL("image/jpeg", quality)).find((data) => data.length < MAX_IMAGE);
        if (!image) throw new Error("That design has too much detail to store.");
        await send("PUT", "designs", { activity: key, image });
        editor.close();
        await load();
        editor.message.textContent = `Saved the design for ${title}.`;
      }));
      editor.open(`Check the design for ${title}`,
        el("p", "mb-3 text-sm text-gray-700", "Check that the sample words sit in the gaps. Nothing is saved yet."),
        el("div", "max-w-2xl", await sample(canvas, key)), error, el("div", "mt-4 flex gap-3", save, editor.cancel()));
    } catch (reason) {
      editor.open("Could not use that image", el("p", "text-sm text-red-700", (reason as Error).message), el("div", "mt-4", editor.cancel()));
    }
  }

  async function load(): Promise<void> {
    const { designs } = await get<{ designs: Design[] }>("designs");
    const titles = new Map([["", "all activities together"], ...teams.map((t) => [t.activity.toLowerCase(), t.activity] as [string, string])]);
    for (const { activity_key } of designs) if (!titles.has(activity_key)) titles.set(activity_key, activity_key);
    list.replaceChildren(...[...titles].map(([key, title]) => {
      const saved = designs.find((d) => d.activity_key === key);
      const box = el("div", "mt-2 text-sm text-gray-600", saved ? "Loading…" : key ? "None yet, so the design for all activities is used." : "None yet. Add this one first.");
      if (saved) {
        void get<{ image: string }>("designs", { image: "1", activity: key })
          .then(async ({ image }) => box.replaceChildren(await sample(await readImage(image), key)))
          .catch((reason: Error) => { box.textContent = reason.message; });
      }
      const picker = input("file");
      picker.accept = "image/png,image/jpeg";
      picker.className = "hidden";
      picker.setAttribute("aria-label", `Blank certificate for ${title}`);
      picker.addEventListener("change", () => {
        const file = picker.files?.[0];
        picker.value = "";
        if (file) void choose(key, title, file);
      });
      return el("section", "", el("h2", "text-lg font-semibold text-gray-900", title[0].toUpperCase() + title.slice(1)), box,
        el("div", "mt-3", button(saved ? "Replace design" : "Add design", SECONDARY, () => picker.click()), picker));
    }));
  }

  await load();
  root.replaceChildren(
    el("p", "px-4 pt-4 text-sm text-gray-700", "Blank certificates, shown with sample details. Leave gaps for the name, hours and dates in the same places as the current designs."),
    editor.message, editor.panel, list);
}
