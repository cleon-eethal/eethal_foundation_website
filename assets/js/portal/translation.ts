/** Translation: make a worksheet from a story's PDF, list the ones made, and Manage > Translation. */

import { localTime } from "./email.ts";
import { linkFromFile, readStory, storyNumber, type Story } from "./story.ts";
import { Editor, LINK, PRIMARY, SECONDARY, button, el, field, get, input, select, send, table } from "./ui.ts";
import { newTabLink, sheetAddress } from "./years.ts";

interface Settings { google_email: string; folder_id: string; chatgpt_address: string; chatgpt_deployment: string; updated_at: string; updated_by: string }
interface Worksheet { google_id: string; title: string; link: string; words: number; created_at: string; created_by: string }
interface Existing { google_id: string; name: string; created: string }
interface Translation { settings: Settings | null; worksheets: Worksheet[] }

const NOT_SET_UP = "Translation has not been set up yet. An admin can do it once, for everyone, under Manage > Translation.";
const folderAddress = (id: string) => `https://drive.google.com/drive/folders/${encodeURIComponent(id)}`;
const SERVICES = [["google", "Google"], ["chatgpt", "ChatGPT"]] as const;
type Service = (typeof SERVICES)[number][0];

/** One service's translation of one row. */
interface Cell {
  waiting: boolean; problem?: string;
  /** The Tamil, and the English it was made from. */
  tamil?: string; english?: string;
  /** The version shown before this one, and whether this one is from Google's other model. */
  spare?: string; other?: boolean;
}
interface Row { page: string; text: HTMLInputElement | HTMLTextAreaElement; node: HTMLElement; cells: Record<Service, Cell> }

/** Nothing if the English has changed since. Undoing the change brings the Tamil back. */
const tamilOf = ({ text, cells }: Row, service: Service) => (cells[service].english === text.value.trim() ? cells[service].tamil : undefined);

async function readFile(file: File): Promise<Story> {
  const { readPdf } = await import(document.getElementById("portal")!.dataset.pdfReader!) as typeof import("./pdf-reader.ts");
  let texts: string[];
  try {
    texts = await readPdf(file);
  } catch {
    throw new Error("This file could not be read. Is it a PDF?");
  }
  return readStory(texts);
}

const existing = async (title: string, link: string) => (await get<{ worksheets: Existing[] }>("translation/existing", { title, link })).worksheets;
const existingList = (found: Existing[]) => el("ul", "mt-2 list-disc space-y-1 pl-5 text-sm text-gray-700",
  ...found.map((w) => el("li", "", newTabLink(w.name, sheetAddress(w.google_id)), `, made ${new Date(w.created).toLocaleDateString()}`)));

export async function showWorksheetMaker(root: HTMLElement): Promise<void> {
  const { settings } = await get<Translation>("translation");
  if (!settings) {
    root.replaceChildren(el("p", "p-6 text-gray-700", NOT_SET_UP));
    return;
  }
  const file = input("file");
  file.accept = ".pdf,application/pdf";
  const problem = el("p", "mt-3 text-sm text-red-700");
  problem.setAttribute("role", "alert");
  const story = el("div");
  let latest = 0;
  file.addEventListener("change", async () => {
    const chosen = file.files?.[0];
    if (!chosen) return;
    const request = ++latest;
    problem.textContent = "";
    story.replaceChildren(el("p", "p-4 text-sm text-gray-600", "Reading the PDF…"));
    try {
      const found = await readFile(chosen);
      const address = linkFromFile(chosen.name);
      if (request !== latest) return;
      const open = () => story.replaceChildren(storyForm(found, address));
      story.replaceChildren(el("p", "p-4 text-sm text-gray-600", "Checking whether this story already has a worksheet…"));
      let before: Existing[] = [];
      let failed = "";
      try {
        before = await existing(found.title, address);
      } catch (reason) {
        failed = (reason as Error).message;
      }
      if (request !== latest) return;
      if (before.length || failed) story.replaceChildren(confirmStory(found.title, before, failed, open, () => { file.value = ""; story.replaceChildren(); file.focus(); }));
      else open();
    } catch (error) {
      if (request !== latest) return;
      story.replaceChildren();
      problem.textContent = (error as Error).message;
    }
  });
  root.replaceChildren(
    el("section", "p-4", el("p", "mb-3 text-sm text-gray-700", "Download the story's PDF from StoryWeaver, then choose it here. Nothing is translated until you ask."),
      el("div", "max-w-md", field("Story PDF", file)), problem), story);
}

/** Ask before starting a story that may already have been given out. */
function confirmStory(title: string, found: Existing[], failed: string, proceed: () => void, stop: () => void): HTMLElement {
  const box = el("section", "rounded-lg border border-amber-500 bg-amber-50 p-4",
    el("h2", "text-lg font-semibold text-gray-900", failed ? "Could not check for existing worksheets" : found.length === 1 ? `“${title}” already has a worksheet` : `“${title}” already has ${found.length} worksheets`),
    failed ? el("p", "mt-2 text-sm text-gray-700", `${failed}. This story may already have one.`) : existingList(found),
    el("p", "mt-3 text-sm text-gray-700", "Do you want to make another worksheet for this story?"),
    el("div", "mt-3 flex flex-wrap gap-3", button("Choose another PDF", PRIMARY, stop), button(failed ? "Continue without checking" : "Yes, make another", SECONDARY, proceed)));
  box.setAttribute("role", "alert");
  return el("div", "p-4", box);
}

function storyForm(found: Story, address: string): HTMLElement {
  const title = input("text");
  title.value = found.title;
  title.maxLength = 200;
  const link = input("url");
  link.value = address;
  link.placeholder = "https://storyweaver.org.in/en/stories/…";
  const level = select("Choose a level", ["1", "2", "3", "4"].map((n) => [n, `Level ${n}`]));
  level.value = found.level ? String(found.level) : "";
  const verified = input("checkbox");
  verified.className = "rounded border-gray-300 text-eethal-600";
  // The story was checked when it was chosen. A different link may be a different story.
  const made = el("div", "text-sm text-amber-900 sm:col-span-2");
  let checked = storyNumber(address);
  link.addEventListener("change", async () => {
    const number = storyNumber(link.value);
    if (number === checked) return;
    checked = number;
    made.replaceChildren();
    const before = number ? await existing("", link.value).catch(() => []) : [];
    if (number === checked && before.length) made.replaceChildren("This link already has a worksheet:", existingList(before));
  });

  // The title is page 1 and the description comes last, as volunteers expect.
  const row = (page: string, text: HTMLInputElement | HTMLTextAreaElement, className = ""): Row => {
    const made: Row = { page, text, node: el("div", `grid content-start gap-4 text-sm sm:grid-cols-2 ${className}`), cells: { google: { waiting: false }, chatgpt: { waiting: false } } };
    text.addEventListener("input", () => draw());
    return made;
  };
  const titleRow = row("1", title, "sm:col-span-2");
  const boxes = [...found.pages, { page: "Description", english: found.description }].map(({ page, english }) => {
    const text = document.createElement("textarea");
    text.value = english;
    text.rows = Math.min(8, Math.max(2, Math.ceil(english.length / 60)));
    return row(page, text);
  });
  const rows = [titleRow, ...boxes];
  const included = () => rows.filter(({ text }) => text.value.trim());
  const missing = (service: Service) => included().filter((r) => !tamilOf(r, service));

  const error = el("p", "mt-3 text-sm text-red-700");
  error.setAttribute("role", "alert");
  const translate = button("", PRIMARY, () => void translateMissing());
  const create = button("Create worksheet", PRIMARY, () => void makeWorksheet());
  const note = el("p", "text-sm text-gray-600");
  note.setAttribute("role", "status");
  const actions = el("div", "mt-4 flex flex-wrap items-center gap-3", translate, create, note);
  let creating = false;

  function drawRow(r: Row, started: boolean): void {
    r.text.disabled = creating || SERVICES.some(([service]) => r.cells[service].waiting);
    const name = r.page === "Description" ? "the description" : r === titleRow ? "the title" : `page ${r.page}`;
    r.node.replaceChildren(...(started && r.text.value.trim() ? SERVICES.map(([service, title]) => {
      const { waiting, problem } = r.cells[service];
      const text = tamilOf(r, service);
      const again = button(waiting ? "Translating…" : text ? "↻ Another version" : "Translate", `${LINK} disabled:text-gray-500 disabled:no-underline`, () => void translateRows(service, [r], Boolean(text)));
      again.disabled = waiting || creating;
      again.dataset.service = service;
      again.setAttribute("aria-label", `${text ? "Another" : "Get a"} ${title} translation of ${name}`);
      return el("div", "", el("div", "flex flex-wrap items-baseline justify-between gap-x-3", el("span", "font-medium text-gray-600", title), again),
        ...(text ? [el("p", "whitespace-pre-wrap text-gray-900", text)] : []), ...(problem ? [el("p", "text-red-700", problem)] : []));
    }) : []));
  }

  function draw(): void {
    const started = rows.some((r) => SERVICES.some(([service]) => r.cells[service].tamil || r.cells[service].waiting || r.cells[service].problem));
    for (const r of rows) drawRow(r, started);
    const some = rows.some((r) => SERVICES.some(([service]) => tamilOf(r, service)));
    const left = new Set(SERVICES.flatMap(([service]) => missing(service))).size;
    const waiting = rows.some((r) => SERVICES.some(([service]) => r.cells[service].waiting));
    translate.textContent = some ? `Translate the ${left === 1 ? "page" : `${left} pages`} still missing` : "Get AI translations";
    translate.className = some ? SECONDARY : PRIMARY;
    translate.classList.toggle("hidden", !left);
    create.classList.toggle("hidden", !some);
    translate.disabled = create.disabled = waiting || creating;
    for (const node of [link, level, verified]) node.disabled = creating;
    note.textContent = creating ? "Creating the worksheet…" : waiting ? "Translating…" : some && left ? "Anything still missing will be blank in the worksheet." : "";
  }

  /** Ask one service about some rows. another asks for a different version of what is there. */
  async function translateRows(service: Service, wanted: Row[], another = false): Promise<void> {
    const cells = wanted.map((r) => r.cells[service]);
    const [cell] = cells;
    // Google only has two versions, so going back to one already seen needs no request.
    if (service === "google" && another && cell.spare) {
      [cell.tamil, cell.spare, cell.other] = [cell.spare, cell.tamil, !cell.other];
      draw();
      return focusButton(wanted[0], service);
    }
    const story = included();
    const english = wanted.map(({ text }) => text.value.trim());
    const other = another && !cell.other;
    for (const c of cells) Object.assign(c, { waiting: true, problem: undefined });
    draw();
    try {
      const { tamil } = await send<{ tamil: string[] }>("POST", `translation/${service}`, service === "google" ? { texts: english, other }
        : { texts: story.map(({ text }) => text.value.trim()), tamil: story.map((r) => tamilOf(r, service) ?? ""), only: wanted.map((r) => story.indexOf(r) + 1) });
      cells.forEach((c, i) => Object.assign(c, { spare: another ? c.tamil : undefined, tamil: tamil[i], english: english[i], other }));
    } catch (reason) {
      for (const c of cells) c.problem = (reason as Error).message;
    }
    for (const c of cells) c.waiting = false;
    draw();
    if (another) focusButton(wanted[0], service);
  }

  /** The button that was pressed has been drawn again. */
  function focusButton(r: Row, service: Service): void {
    if (document.activeElement === document.body) r.node.querySelector<HTMLElement>(`[data-service="${service}"]`)?.focus();
  }

  async function translateMissing(): Promise<void> {
    error.textContent = title.value.trim() ? "" : "Enter the title.";
    if (error.textContent) return;
    await Promise.all(SERVICES.map(([service]) => {
      const wanted = missing(service);
      return wanted.length ? translateRows(service, wanted) : null;
    }));
  }

  async function makeWorksheet(): Promise<void> {
    error.textContent = level.value ? "" : "Choose the reading level.";
    if (error.textContent) return level.focus();
    creating = true;
    draw();
    try {
      const { google_id, name } = await send<{ google_id: string; name: string }>("POST", "translation/worksheet", {
        title: title.value, link: link.value, level: Number(level.value), verified: verified.checked,
        pages: included().map((r) => ({ page: r.page, english: r.text.value.trim(), google: tamilOf(r, "google") ?? "", chatgpt: tamilOf(r, "chatgpt") ?? "" })),
      });
      form.replaceChildren(el("p", "text-sm text-green-800", `Created “${name}”.`), el("p", "mt-3", newTabLink("Open the worksheet", sheetAddress(google_id))));
    } catch (reason) {
      creating = false;
      draw();
      error.textContent = (reason as Error).message;
    }
  }

  const form = el("section", "border-t border-gray-200 p-4",
    el("p", "mb-4 text-sm text-gray-700", "Check the English against the story, and correct it if needed. A page left blank is not included."),
    el("div", "grid gap-4 sm:grid-cols-2", field("Title", title), field("StoryWeaver link", link), titleRow.node, field("Reading level", level),
      el("div", "text-sm", el("label", "flex items-center gap-2 font-medium text-gray-700 sm:mt-7", verified, "Verified story"),
        el("p", "mt-1 text-gray-600", "The worksheet gets the next number, such as SW2-1701, or *SW2-2087 if verified.")), made),
    ...boxes.map(({ page, text, node }) => el("div", "mt-4 grid gap-4 border-t border-gray-100 pt-4 lg:grid-cols-2", field(page === "Description" ? page : `Page ${page}`, text), node)),
    error, actions);
  draw();
  return form;
}

export async function showWorksheets(root: HTMLElement): Promise<void> {
  const { settings, worksheets } = await get<Translation>("translation");
  root.replaceChildren(
    el("p", "p-4 text-sm text-gray-700", "Worksheets made in this portal. Older ones are only in Google Drive. ", ...(settings ? [newTabLink("Open the folder", folderAddress(settings.folder_id))] : [])),
    table(["Story", "Words", "StoryWeaver", "Made", "By"], worksheets.map((w) => [
      newTabLink(w.title, sheetAddress(w.google_id)), w.words.toLocaleString(), newTabLink(storyNumber(w.link) || "Open", w.link), localTime(w.created_at), w.created_by]), [1], "No worksheets have been made here yet."));
}

export async function showTranslationSettings(root: HTMLElement): Promise<void> {
  const editor = new Editor();
  const page = el("div", "p-4");

  async function load(): Promise<void> {
    const { settings } = await get<Translation>("translation");
    const edit = () => {
      const text = (type: string, value = "", longest = 500) => Object.assign(input(type), { value, maxLength: longest, required: true });
      const folder = text("url", settings ? folderAddress(settings.folder_id) : "");
      const address = text("url", settings?.chatgpt_address);
      address.placeholder = "https://NAME.openai.azure.com";
      const deployment = text("text", settings?.chatgpt_deployment, 200);
      const googleKey = input("file");
      googleKey.accept = ".json,application/json";
      const chatGptKey = text("password");
      chatGptKey.autocomplete = "new-password"; // or the browser may fill in someone's own password
      googleKey.required = chatGptKey.required = !settings;
      const note = (words: string) => el("p", "text-sm text-gray-600 sm:col-span-2 lg:col-span-3", words);
      editor.form(settings ? "Edit translation settings" : "Set up translation", [
        field("Google Drive folder link", folder), field("Azure address", address), field("ChatGPT deployment name", deployment),
        field(settings ? "New Google key file (.json)" : "Google key file (.json)", googleKey), field(settings ? "New Azure key" : "Azure key", chatGptKey),
        note(`${settings ? "Leave a key empty to keep the one in use. " : ""}Everything is tried before anything is saved. Keys are stored encrypted and are never shown again.`),
        note(`Share the folder, as Editor, with ${settings ? `${settings.google_email}, or with the new account if the key file is for another one` : "the client_email that is in the Google key file"}.`),
      ], async () => {
        await send("PUT", "translation", { folder: folder.value, chatgpt_address: address.value, chatgpt_deployment: deployment.value,
          google_key: await googleKey.files?.[0]?.text() ?? "", chatgpt_key: chatGptKey.value });
        editor.close();
        await load();
        editor.message.textContent = "Saved. Both keys work.";
      });
    };
    if (!settings) {
      page.replaceChildren(el("p", "text-sm text-gray-700", "Translation has not been set up yet. It is done once, for every admin."), el("div", "mt-3", button("Set up", PRIMARY, edit)));
      return;
    }
    page.replaceChildren(
      el("p", "text-sm text-gray-700", "Every admin uses these settings. New worksheets go in ", newTabLink("this folder", folderAddress(settings.folder_id)), "."),
      el("p", "mt-1 text-sm text-gray-700", `ChatGPT is the deployment “${settings.chatgpt_deployment}” at ${settings.chatgpt_address}. Google signs in as ${settings.google_email}.`),
      el("p", "mt-1 text-sm text-gray-600", `Changed ${localTime(settings.updated_at)} by ${settings.updated_by}.`),
      el("div", "mt-3", button("Edit settings or keys", SECONDARY, edit)));
  }

  await load();
  editor.message.classList.add("pt-4");
  root.replaceChildren(editor.message, editor.panel, page);
}
