/** Shared page helpers. Text is always set as text, never as HTML. */

export type Child = Node | string;
export const LINK = "text-left font-medium text-eethal-600 hover:underline";
export const PRIMARY = "rounded-md bg-eethal-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50";
export const SECONDARY = "rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700";

export function el(tag: string, className = "", ...children: Child[]): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
}

export function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const node = el("button", className, label) as HTMLButtonElement;
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

export const hours = (minutes: number | null) => ((minutes ?? 0) / 60).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Save a file made in the browser. */
export function download(file: Blob, name: string): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** An error reported by the server. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function answer<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({ error: "No answer from the server" }));
  if (!response.ok) throw new ApiError(body.error, response.status);
  return body as T;
}

export async function get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
  const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value));
  return answer(await fetch(`/api/${path}?${query}`));
}

export async function send<T>(method: "POST" | "PUT" | "DELETE", path: string, body: unknown = {}): Promise<T> {
  return answer(await fetch(`/api/${path}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
}

export async function signOut(): Promise<void> {
  await answer(await fetch("/auth/logout", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }));
}

export function field(label: string, input: HTMLElement): HTMLElement {
  input.className = "mt-1 block w-full rounded-md border-gray-300 text-sm";
  return el("label", "text-sm font-medium text-gray-700", label, input);
}

export function input(type: string): HTMLInputElement {
  const node = document.createElement("input");
  node.type = type;
  return node;
}

export function select(all: string, choices: [string, string][]): HTMLSelectElement {
  const node = document.createElement("select");
  node.append(new Option(all, ""), ...choices.map(([value, label]) => new Option(label, value)));
  return node;
}

export function table(headers: Child[], rows: Child[][], numeric: number[] = [], empty = "No hours match these filters.", sorted?: { column: number; descending: boolean }): HTMLElement {
  const align = (column: number) => (numeric.includes(column) ? "text-right tabular-nums" : "text-left");
  if (!rows.length) return el("p", "p-6 text-gray-600", empty);
  const heads = headers.map((h, i) => el("th", `px-3 py-2 font-semibold ${align(i)}`, h));
  if (sorted) heads[sorted.column].setAttribute("aria-sort", sorted.descending ? "descending" : "ascending");
  return el("div", "overflow-x-auto", el("table", "min-w-full text-sm",
    el("thead", "bg-eethal-50 text-gray-700", el("tr", "", ...heads)),
    el("tbody", "divide-y divide-gray-200", ...rows.map((row) => el("tr", "", ...row.map((cell, i) => el("td", `px-3 py-2 ${align(i)}`, cell)))))));
}

/** A message line plus a panel that holds one form at a time, shared by the pages where data is edited. */
export class Editor {
  message = el("p", "px-4 text-sm text-green-800");
  panel = el("div");

  constructor() {
    this.message.setAttribute("role", "status");
  }

  open(title: string, ...children: Child[]): void {
    this.message.textContent = "";
    this.panel.replaceChildren(el("section", "m-4 rounded-lg border border-eethal-600 p-4", el("h2", "mb-3 text-lg font-semibold text-gray-900", title), ...children));
    this.panel.scrollIntoView({ block: "center" });
  }

  close(message = ""): void {
    this.panel.replaceChildren();
    this.message.textContent = message;
  }

  cancel(): HTMLElement {
    return button("Cancel", SECONDARY, () => this.close());
  }

  errorLine(): HTMLElement {
    const node = el("p", "mt-3 text-sm text-red-700");
    node.setAttribute("role", "alert");
    return node;
  }

  /** Run a save, showing any error in the panel and blocking double clicks. */
  async attempt(trigger: HTMLButtonElement, error: HTMLElement, action: () => Promise<void>): Promise<void> {
    trigger.disabled = true;
    error.textContent = "";
    try {
      await action();
    } catch (reason) {
      error.textContent = (reason as Error).message;
    }
    trigger.disabled = false;
  }

  /** Open a form with Save and Cancel, and Delete (which asks first) if given. */
  form(title: string, fields: Child[], save: () => Promise<void>, remove?: { warning: string; run: () => Promise<void> }): void {
    const error = this.errorLine();
    const submit = el("button", PRIMARY, "Save") as HTMLButtonElement;
    const actions = el("div", "mt-4 flex flex-wrap items-center gap-3", submit, this.cancel());
    if (remove) {
      const start = button("Delete…", "ml-auto text-sm font-medium text-red-700 hover:underline", () => {
        const confirm = button("Yes, delete", "rounded-md bg-red-700 px-4 py-2 text-sm font-medium text-white", () => void this.attempt(confirm, error, remove.run));
        start.replaceWith(el("span", "ml-auto text-sm text-gray-700", remove.warning), confirm);
      });
      actions.append(start);
    }
    const form = el("form", "", el("div", "grid gap-4 sm:grid-cols-2 lg:grid-cols-3", ...fields), error, actions);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.attempt(submit, error, save);
    });
    this.open(title, form);
    form.querySelector<HTMLElement>("input, select")?.focus();
  }
}
