/** Translation: make a worksheet from a story's PDF, list the ones made, and Manage > Translation. */

import { localTime } from "./email.ts";
import { linkFromFile, readStory, storyNumber, type Story } from "./story.ts";
import { Editor, LINK, PRIMARY, SECONDARY, button, el, field, get, input, send, table } from "./ui.ts";
import { newTabLink, sheetAddress } from "./years.ts";

interface Settings { google_email: string; folder_id: string; chatgpt_address: string; chatgpt_deployment: string; updated_at: string; updated_by: string }
interface Worksheet { google_id: string; title: string; link: string; words: number; created_at: string; created_by: string }
interface Translation { settings: Settings | null; worksheets: Worksheet[] }

const folderAddress = (id: string) => `https://drive.google.com/drive/folders/${encodeURIComponent(id)}`;
const SERVICES = [["google", "Google"], ["chatgpt", "ChatGPT"]] as const;
type Service = (typeof SERVICES)[number][0];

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

export async function showWorksheetMaker(root: HTMLElement): Promise<void> {
  const { settings, worksheets } = await get<Translation>("translation");
  if (!settings) {
    root.replaceChildren(el("p", "p-6 text-gray-700", "Translation has not been set up yet. Enter the keys under Manage > Translation."));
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
      if (request === latest) story.replaceChildren(storyForm(found, linkFromFile(chosen.name), worksheets));
    } catch (error) {
      if (request !== latest) return;
      story.replaceChildren();
      problem.textContent = (error as Error).message;
    }
  });
  root.replaceChildren(
    el("section", "p-4", el("p", "mb-3 text-sm text-gray-700", "Download the story's PDF from StoryWeaver, then choose it here. Nothing is sent until you ask for suggestions."),
      el("div", "max-w-md", field("Story PDF", file)), problem), story);
}

function storyForm(found: Story, address: string, worksheets: Worksheet[]): HTMLElement {
  const title = input("text");
  title.value = found.title;
  title.maxLength = 200;
  const link = input("url");
  link.value = address;
  link.placeholder = "https://storyweaver.org.in/en/stories/…";
  const made = el("p", "text-sm text-amber-900 sm:col-span-2");
  const checkMade = () => {
    const number = storyNumber(link.value);
    const before = number ? worksheets.filter((w) => storyNumber(w.link) === number) : [];
    made.replaceChildren(...before.flatMap((w) => ["This story already has a worksheet: ", newTabLink(w.title, sheetAddress(w.google_id)), `, made ${localTime(w.created_at)} by ${w.created_by}. `]));
  };
  link.addEventListener("input", checkMade);
  checkMade();

  // The title is page 1 and the description comes last, as volunteers expect.
  let tamil: Partial<Record<Service, string[]>> = {};
  let asked: { page: string; english: string }[] = [];
  const box = (page: string, english: string) => {
    const text = document.createElement("textarea");
    text.value = english;
    text.rows = Math.min(8, Math.max(2, Math.ceil(english.length / 60)));
    text.addEventListener("input", forget);
    return { page, text, suggestions: el("div", "grid gap-4 text-sm sm:grid-cols-2") };
  };
  const boxes = [...found.pages.map(({ page, english }) => box(page, english)), box("Description", found.description)];
  const titleRow = { page: "1", text: title, suggestions: el("div", "grid gap-4 text-sm sm:grid-cols-2 sm:col-span-2") };
  title.addEventListener("input", forget);
  const rows = [titleRow, ...boxes];

  const error = el("div", "mt-3 text-sm text-red-700");
  error.setAttribute("role", "alert");
  const suggest = button("Get suggestions", PRIMARY, () => void getSuggestions(SERVICES.map(([service]) => service)));
  const create = button("Create worksheet", PRIMARY, () => void makeWorksheet());
  const note = el("p", "text-sm text-gray-600");
  note.setAttribute("role", "status");
  const actions = el("div", "mt-4 flex flex-wrap items-center gap-3", suggest, create, note);

  /** Suggestions for text that has since changed would be wrong. */
  function forget(): void {
    tamil = {};
    asked = [];
    error.replaceChildren();
    draw();
  }

  function draw(message = ""): void {
    for (const row of rows) {
      const at = asked.findIndex(({ page }) => page === row.page);
      row.suggestions.replaceChildren(...SERVICES.flatMap(([service, name]) => {
        const text = at < 0 ? undefined : tamil[service]?.[at];
        return text ? [el("div", "", el("p", "font-medium text-gray-600", name), el("p", "whitespace-pre-wrap text-gray-900", text))] : [];
      }));
    }
    const some = SERVICES.some(([service]) => tamil[service]);
    suggest.className = some ? SECONDARY : PRIMARY;
    suggest.textContent = some ? "Get new suggestions" : "Get suggestions";
    create.classList.toggle("hidden", !some);
    note.textContent = message;
  }

  /** Nothing may be edited while waiting, so the answers belong to the text that is shown. */
  function busy(waiting: boolean): void {
    for (const node of [suggest, create, link, ...rows.map(({ text }) => text)]) node.disabled = waiting;
  }

  async function getSuggestions(services: Service[]): Promise<void> {
    const current = rows.map(({ page, text }) => ({ page, english: text.value.trim() })).filter(({ english }) => english);
    error.replaceChildren();
    if (!title.value.trim()) return error.replaceChildren("Enter the title.");
    asked = current;
    for (const service of services) delete tamil[service];
    busy(true);
    draw("Translating the whole story. This can take a minute…");
    const texts = asked.map(({ english }) => english);
    const answers = await Promise.allSettled(services.map(async (service) => {
      tamil[service] = (await send<{ tamil: string[] }>("POST", `translation/${service}`, { texts })).tamil;
    }));
    busy(false);
    const failed = services.filter((_, i) => answers[i].status === "rejected");
    error.replaceChildren(...answers.flatMap((answer) => (answer.status === "rejected" ? [el("p", "", (answer.reason as Error).message)] : [])),
      ...(failed.length ? [button("Try again", `mt-1 ${LINK}`, () => void getSuggestions(failed))] : []));
    draw(failed.length === 1 && Object.keys(tamil).length ? "You can still create the worksheet. The missing column will be blank." : "");
  }

  async function makeWorksheet(): Promise<void> {
    error.replaceChildren();
    busy(true);
    note.textContent = "Creating the worksheet…";
    try {
      const { google_id } = await send<{ google_id: string }>("POST", "translation/worksheet", {
        title: title.value, link: link.value,
        pages: asked.map((row, i) => ({ ...row, google: tamil.google?.[i] ?? "", chatgpt: tamil.chatgpt?.[i] ?? "" })),
      });
      form.replaceChildren(el("p", "text-sm text-green-800", `Created the worksheet for ${title.value.trim()}. `), el("p", "mt-3", newTabLink("Open the worksheet", sheetAddress(google_id))));
    } catch (reason) {
      busy(false);
      note.textContent = "";
      error.replaceChildren((reason as Error).message);
    }
  }

  const form = el("section", "border-t border-gray-200 p-4",
    el("p", "mb-4 text-sm text-gray-700", "Check the English against the story, and correct it if needed. A page left blank is not included."),
    el("div", "grid gap-4 sm:grid-cols-2", field("Title", title), field("StoryWeaver link", link), titleRow.suggestions, made),
    ...boxes.map(({ page, text, suggestions }) => el("div", "mt-4 grid gap-4 border-t border-gray-100 pt-4 lg:grid-cols-2", field(page === "Description" ? page : `Page ${page}`, text), suggestions)),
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
      const key = input("file");
      key.accept = ".json,application/json";
      key.required = !settings;
      const folder = input("url");
      folder.required = true;
      folder.placeholder = "https://drive.google.com/drive/folders/…";
      folder.value = settings ? folderAddress(settings.folder_id) : "";
      const address = input("url");
      address.required = true;
      address.placeholder = "https://NAME.openai.azure.com";
      address.value = settings?.chatgpt_address ?? "";
      const deployment = input("text");
      deployment.required = true;
      deployment.maxLength = 200;
      deployment.value = settings?.chatgpt_deployment ?? "";
      const chatGptKey = input("password");
      chatGptKey.required = !settings;
      chatGptKey.autocomplete = "off";
      const keep = settings ? " (leave blank to keep)" : "";
      editor.form("Translation settings", [
        field(`Google service account key file${keep}`, key), field("Google Drive folder link", folder), field("Azure address", address),
        field("ChatGPT deployment name", deployment), field(`Azure key${keep}`, chatGptKey),
        el("p", "text-sm text-gray-600 sm:col-span-2 lg:col-span-3", "Share the folder with the service account as Editor. Google and ChatGPT are both tried before anything is saved."),
      ], async () => {
        await send("PUT", "translation", { google_key: await key.files?.[0]?.text() ?? "", folder: folder.value, chatgpt_address: address.value, chatgpt_deployment: deployment.value, chatgpt_key: chatGptKey.value });
        editor.close();
        await load();
        editor.message.textContent = "Both keys work. Saved.";
      });
    };
    page.replaceChildren(
      ...(settings ? [
        el("p", "text-sm text-gray-700", `Google signs in as ${settings.google_email}. New worksheets go in `, newTabLink("this folder", folderAddress(settings.folder_id)), "."),
        el("p", "mt-1 text-sm text-gray-700", `ChatGPT is the deployment “${settings.chatgpt_deployment}” at ${settings.chatgpt_address}.`),
        el("p", "mt-1 text-sm text-gray-600", `Changed ${localTime(settings.updated_at)} by ${settings.updated_by}. The keys are stored encrypted and are never shown.`),
      ] : [el("p", "text-sm text-gray-700", "Worksheets need a Google service account and a ChatGPT deployment on Azure.")]),
      el("div", "mt-3", button(settings ? "Edit" : "Set up", settings ? SECONDARY : PRIMARY, edit)));
  }

  await load();
  editor.message.classList.add("pt-4");
  root.replaceChildren(editor.message, editor.panel, page);
}
