/** Manage > Admins: the Google accounts that may sign in. */

import { Editor, PRIMARY, button, el, field, get, input, send, table } from "./ui.ts";

interface Admin { id: string; email: string; added_at: string; added_by: string }

export async function showAdmins(root: HTMLElement, user: string): Promise<void> {
  const editor = new Editor();
  const list = el("div");

  const done = async (text: string) => {
    editor.close();
    await load();
    editor.message.textContent = text;
  };

  function add(): void {
    const email = input("email");
    email.required = true;
    email.placeholder = "name@gmail.com";
    editor.form("Add an admin", [
      field("Google account email", email),
      el("p", "text-sm text-gray-600 sm:col-span-2 lg:col-span-3", "They can see and change everything here, including volunteers' details. No email is sent, so let them know yourself."),
    ], async () => {
      await send("POST", "admins", { email: email.value });
      await done(`Added ${email.value}.`);
    });
  }

  function remove(admin: Admin): void {
    const error = editor.errorLine();
    const confirm = button("Yes, remove", "rounded-md bg-red-700 px-4 py-2 text-sm font-medium text-white", () => void editor.attempt(confirm, error, async () => {
      await send("DELETE", `admins/${admin.id}`);
      if (admin.email === user) location.reload();
      else await done(`Removed ${admin.email}.`);
    }));
    editor.open(`Remove ${admin.email}?`,
      el("p", "text-sm text-gray-700", admin.email === user ? "This is you. You will be signed out and will not be able to come back in." : "They will be signed out straight away."),
      error, el("div", "mt-4 flex items-center gap-3", confirm, editor.cancel()));
  }

  async function load(): Promise<void> {
    const { admins } = await get<{ admins: Admin[] }>("admins");
    list.replaceChildren(table(["Email", "Added", "Added by", ""], admins.map((a) => [
      a.email === user ? `${a.email} (you)` : a.email, a.added_at.slice(0, 10), a.added_by,
      button("Remove", "text-sm font-medium text-red-700 hover:underline", () => remove(a))]), [], "No admins yet, so nobody can sign in."));
  }

  await load();
  root.replaceChildren(
    el("p", "px-4 pt-4 text-sm text-gray-700", "Only these people can sign in, using Google. Removing someone takes effect immediately."),
    el("div", "p-4", button("Add an admin", PRIMARY, add)), editor.message, editor.panel, list);
}
