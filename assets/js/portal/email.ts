/** Emailing one volunteer their report and certificates: preview, test, send, and what was sent before. */

import { parts } from "./mail-parts.ts";
import type { Attachment } from "./papers.ts";
import { LINK, PRIMARY, SECONDARY, ApiError, answer, button, el, field, get, input, table } from "./ui.ts";

export interface Sent {
  first_date: string; last_date: string; test: number; recipients: string; status: "sending" | "sent" | "failed"; error: string; created_at: string; created_by: string;
}
export interface Preview {
  name: string; listed: boolean; first: string; last: string; recipients: string[]; copied: string[]; subject: string; body: string;
  withoutTeachers: string[]; history: Sent[]; sender: string | null; tester: string; testOnly: boolean;
}

export const localTime = (utc: string) => new Date(`${utc.replace(" ", "T")}Z`).toLocaleString();
export const sentStatus = ({ status, test, error }: Sent) => (status === "sent" ? (test ? "Test sent" : "Sent") : status === "failed" ? `Not sent: ${error}` : "Not sure. Look in Gmail's Sent folder");

const base64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve((reader.result as string).split(",", 2)[1]);
  reader.onerror = () => reject(new Error("Could not read an attachment"));
  reader.readAsDataURL(blob);
});

/** The email that already covers any of these dates, if there is one. One that may have been sent counts. */
export const emailedBefore = (mail: Preview) => mail.history.find((h) => !h.test && h.status !== "failed" && h.first_date <= mail.last && h.last_date >= mail.first);

interface Details { person: string; from: string; to: string; test: boolean; again: boolean; recipients: string[]; copied: string[]; subject: string; body: string }

/** Send one email. Returns who it went to, or throws with a reason fit to show. */
export async function sendMail(details: Details, attachments: Attachment[]): Promise<string[]> {
  const files = await Promise.all(attachments.map(async ({ name, blob }) => ({ name, type: blob.type, base64: await base64(blob) })));
  const boundary = `portal-${crypto.randomUUID()}`;
  try {
    const { recipients } = await answer<{ recipients: string[] }>(await fetch("/api/mail/send", {
      method: "POST", headers: { "Content-Type": "application/x-portal-mail" }, body: `${JSON.stringify({ ...details, boundary })}\n${parts(files, boundary)}`,
    }));
    return recipients;
  } catch (reason) {
    if (reason instanceof ApiError) throw reason;
    throw new Error(`${(reason as Error).message}. Reload the page to see whether it was sent.`);
  }
}

export async function emailPanel(person: string, from: string, to: string, makeFiles: Promise<Attachment[]>): Promise<HTMLElement> {
  const root = el("section", "mt-8 border-t border-gray-200 pt-6");
  const message = el("p", "mt-3 text-sm text-green-800");
  message.setAttribute("role", "status");
  // Changes for this one email. They are kept while tests are sent, and dropped after the real one.
  let words: { subject: string; body: string } | null = null;

  async function draw(): Promise<void> {
    const mail = await get<Preview>("mail/preview", { person, from, to });
    const error = el("p", "mt-3 text-sm text-red-700");
    error.setAttribute("role", "alert");
    const actions = el("div", "mt-4 flex flex-wrap items-center gap-3");
    const subject = input("text");
    subject.maxLength = 200;
    const body = document.createElement("textarea");
    body.rows = 18;
    body.maxLength = 5000;
    const reset = button("Undo my changes", `text-sm ${LINK}`, () => { words = null; showWords(); });
    const showWords = () => {
      subject.value = (words ?? mail).subject;
      body.value = (words ?? mail).body;
      reset.classList.toggle("invisible", !words);
    };
    for (const node of [subject, body]) {
      node.addEventListener("input", () => {
        words = subject.value === mail.subject && body.value === mail.body ? null : { subject: subject.value, body: body.value };
        reset.classList.toggle("invisible", !words);
      });
    }
    showWords();
    const earlier = emailedBefore(mail);

    async function send(test: boolean): Promise<void> {
      const buttons = [...actions.querySelectorAll("button")];
      for (const node of [...buttons, subject, body, reset]) node.disabled = true;
      error.textContent = "";
      message.textContent = "Sending…";
      try {
        const recipients = await sendMail({ person, from, to, test, again: Boolean(earlier), recipients: mail.recipients, copied: mail.copied, subject: subject.value, body: body.value }, await makeFiles);
        if (!test) words = null;
        await draw();
        message.textContent = `${test ? "Test sent" : "Sent"} to ${recipients.join(", ")}.`;
      } catch (reason) {
        message.textContent = "";
        await draw().catch(() => {}); // the list below may have a new line
        root.querySelector("[role=alert]")!.textContent = (reason as Error).message;
      }
    }

    const offer = () => {
      const real = button(earlier ? "Send again…" : "Send…", PRIMARY, () => {
        actions.replaceChildren(
          el("span", "text-sm text-gray-800", `${earlier ? `Already sent on ${localTime(earlier.created_at)}. Send another` : "Send"} to ${mail.recipients.join(" and ")}${mail.copied.length ? `, copying ${mail.copied.length === 1 ? "1 person" : `${mail.copied.length} people`}` : ""}?`),
          button("Yes, send", PRIMARY, () => void send(false)), button("Cancel", SECONDARY, offer));
      });
      real.disabled = mail.testOnly || !mail.recipients.length;
      actions.replaceChildren(button("Send a test to me", SECONDARY, () => void send(true)), real,
        ...(mail.testOnly ? [el("span", "text-sm text-gray-600", "This development copy can only send tests.")] : []));
    };

    const line = (label: string, value: string) => [el("dt", "font-medium text-gray-700", label), el("dd", "break-words text-gray-900", value)];
    const warning = (text: string) => el("p", "mt-3 rounded-md border border-amber-500 bg-amber-50 px-3 py-2 text-sm text-amber-900", text);
    const files = el("dd", "text-gray-900", "Preparing…");
    root.replaceChildren(
      el("h2", "text-lg font-semibold text-gray-900", "Email"),
      ...(mail.recipients.length ? [] : [warning(mail.listed ? "No email address is listed for this volunteer or a parent. Add one under Manage > Volunteer info." : "This volunteer is not in the volunteer info, so there is no email address. Add them under Manage > Volunteer info, with the same spelling.")]),
      ...(mail.withoutTeachers.length ? [warning(`Nobody is listed to copy for ${mail.withoutTeachers.join(", ")}. Add them under Manage > Organizations & teams.`)] : []),
      el("dl", "mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm", ...line("From", mail.sender ?? "Not connected"), ...line("To", mail.recipients.join(", ") || "–"),
        ...line("Copied", mail.copied.join(", ") || "–"), el("dt", "font-medium text-gray-700", "Attached"), files),
      el("div", "mt-4 max-w-3xl space-y-3", field("Subject", subject), field("Message", body),
        el("div", "flex flex-wrap items-baseline justify-between gap-3 text-sm text-gray-600", "Changes here are for this email only.", reset)),
      message, error, actions,
      ...(mail.history.length ? [el("h3", "mt-6 text-sm font-semibold text-gray-900", "Sent before"),
        table(["When", "Hours from", "To", "Result", "By"], mail.history.map((h) => [localTime(h.created_at), `${h.first_date} to ${h.last_date}`, h.recipients, sentStatus(h), h.created_by]))] : []));

    if (!mail.sender) actions.replaceChildren(el("span", "text-sm text-gray-700", "Connect a Gmail account under Manage > Email to send this."));
    makeFiles.then((made) => {
      files.textContent = made.map((f) => f.name).join(", ");
      if (mail.sender) offer();
    }, () => {
      files.textContent = "Not ready. Fix the problem above first.";
    });
  }

  await draw();
  return root;
}
