/** Manage > Email: the Gmail account, the words, and everything that was sent. */

import { localTime, sentStatus, type Sent } from "./email.ts";
import { Editor, PRIMARY, SECONDARY, button, el, field, get, input, send, table } from "./ui.ts";

interface Mail {
  account: { email: string; connected_at: string; connected_by: string } | null;
  settings: { coordinators: string; subject: string; body: string };
  log: (Sent & { name: string; copied: string })[];
}

/** What Google's answer meant, after connecting an account. */
const ANSWERS: Record<string, string> = {
  connected: "Gmail is connected. Send yourself a test from a volunteer's Report and certificates page.",
  refused: "Google did not give permission to send. Try again, and tick the box that lets the portal send email.",
  failed: "Connecting Gmail did not finish. Please try again.",
  setup: "Google sign-in has not been set up on this site yet.",
};

export async function showMail(root: HTMLElement, answer: string): Promise<void> {
  const editor = new Editor();
  const page = el("div");

  async function load(): Promise<void> {
    const { account, settings, log } = await get<Mail>("mail");
    const connect = el("a", account ? SECONDARY : PRIMARY, account ? "Use another account" : "Connect Gmail") as HTMLAnchorElement;
    connect.href = "/auth/gmail";
    const disconnect = button("Disconnect…", "text-sm font-medium text-red-700 hover:underline", () => {
      const error = editor.errorLine();
      const yes = button("Yes, disconnect", "rounded-md bg-red-700 px-4 py-2 text-sm font-medium text-white", () => void editor.attempt(yes, error, async () => {
        await send("DELETE", "mail");
        editor.close();
        await load();
        editor.message.textContent = "Disconnected.";
      }));
      editor.open(`Stop sending from ${account!.email}?`, el("p", "text-sm text-gray-700", "Nobody can send until an account is connected again."), error,
        el("div", "mt-4 flex gap-3", yes, editor.cancel()));
    });
    const edit = () => {
      const coordinators = input("text");
      coordinators.value = settings.coordinators;
      coordinators.maxLength = 1000;
      coordinators.placeholder = "coordinator@example.org";
      const subject = input("text");
      subject.value = settings.subject;
      subject.maxLength = 200;
      subject.required = true;
      const body = document.createElement("textarea");
      body.value = settings.body;
      body.rows = 18;
      body.maxLength = 5000;
      body.required = true;
      const wide = el("div", "sm:col-span-2 lg:col-span-3", field("Message", body));
      editor.form("Edit the email", [field("Always copy (coordinators)", coordinators), field("Subject", subject), wide,
        el("p", "text-sm text-gray-600 sm:col-span-2 lg:col-span-3", "{name}, {programs} and {period} are filled in for each volunteer, such as “Translation program” and “2025”.")], async () => {
        await send("PUT", "mail", { coordinators: coordinators.value, subject: subject.value, body: body.value });
        editor.close();
        await load();
        editor.message.textContent = "Saved.";
      });
    };
    const heading = (text: string) => el("h2", "text-lg font-semibold text-gray-900", text);
    page.replaceChildren(
      el("section", "p-4", heading("Sent from"),
        el("p", "mt-1 text-sm text-gray-700", account ? `${account.email}, connected ${localTime(account.connected_at)} by ${account.connected_by}. Replies go to this account, and copies are in its Sent folder.`
          : "No account is connected. Emails come from the Gmail account you choose. The portal can send from it, but cannot read its mail."),
        el("div", "mt-3 flex flex-wrap items-center gap-4", connect, ...(account ? [disconnect] : []))),
      el("section", "border-t border-gray-200 p-4", heading("The email"),
        el("p", "mt-1 text-sm text-gray-700", `It goes to the volunteer and their parent, copying their teams' teachers and always: ${settings.coordinators || "nobody yet"}.`),
        el("p", "mt-3 text-sm font-medium text-gray-900", settings.subject),
        el("p", "mt-1 max-w-3xl whitespace-pre-wrap rounded border border-gray-200 bg-gray-50 p-4 text-sm text-gray-800", settings.body),
        el("div", "mt-3", button("Edit", SECONDARY, edit))),
      el("section", "border-t border-gray-200 pt-4", el("div", "px-4 pb-2", heading("Sent")),
        table(["When", "Volunteer", "Hours from", "To", "Copied", "Result", "By"], log.map((m) => [localTime(m.created_at), m.name, `${m.first_date} to ${m.last_date}`, m.recipients, m.copied || "–", sentStatus(m), m.created_by]), [], "Nothing has been sent yet.")));
  }

  await load();
  root.replaceChildren(editor.message, editor.panel, page);
  if (answer === "connected") editor.message.textContent = ANSWERS[answer];
  else if (ANSWERS[answer]) editor.message.replaceChildren(el("span", "text-red-700", ANSWERS[answer]));
  editor.message.classList.add("pt-4");
}
