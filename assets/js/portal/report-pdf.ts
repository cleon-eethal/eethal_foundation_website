/** The Volunteer Log Report: a summary, then every session. */

import { byActivity, type Work } from "./certificates.ts";
import { PAGE, Pdf, textWidth } from "./pdf.ts";

const LEFT = 72;
const WIDTH = PAGE.width - 2 * LEFT;
const BOTTOM = PAGE.height - 60;
const PURPLE: [number, number, number] = [0.455, 0.122, 0.541];
const WHITE: [number, number, number] = [1, 1, 1];
const STRIPE: [number, number, number] = [0.955, 0.945, 0.965];
const ROW = 18;
const time = (minutes: number) => (minutes / 60).toFixed(2);

function shorten(text: string, width: number, size: number): string {
  if (textWidth(text, size) <= width) return text;
  let end = text.length;
  while (end && textWidth(`${text.slice(0, end)}...`, size) > width) end--;
  return `${text.slice(0, end).trim()}...`;
}

function wrap(text: string, width: number, size: number): string[] {
  const lines = [""];
  for (const word of text.split(" ")) {
    const longer = `${lines.at(-1)} ${word}`.trim();
    if (textWidth(longer, size) <= width || !lines.at(-1)) lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  return lines.map((line) => shorten(line, width, size));
}

export function reportPdf(name: string, work: Work[], made: Date): Pdf {
  const pdf = new Pdf(`Volunteer Log Report - ${name}`);
  let y = 84;
  const heading = (text: string) => {
    pdf.text(text, LEFT, y, { size: 14, bold: true, color: PURPLE });
    y += 12;
  };
  /** One table row; y ends up below it. */
  const row = (draw: (baseline: number) => void, fill: [number, number, number] | null, lines = 1) => {
    const height = ROW + (lines - 1) * 12;
    if (fill) pdf.box(LEFT, y, WIDTH, height, fill);
    draw(y + 12.5);
    y += height;
  };

  pdf.text("EETHAL Foundation", PAGE.width / 2, y - 24, { size: 11, align: "center" });
  pdf.text("Volunteer Log Report", PAGE.width / 2, y, { size: 20, bold: true, color: PURPLE, align: "center" });
  y += 36;
  pdf.text("Student:", LEFT, y, { size: 12, bold: true });
  pdf.text(name, LEFT + 54, y, { size: 12 });
  y += 34;

  const total = work.reduce((sum, w) => sum + w.minutes, 0);
  const activities = byActivity(work);
  const dates = work.map((w) => w.date).sort();
  const teams = [...new Set(work.map((w) => w.team ?? "No valid team"))].sort().join(", ");
  const summary: [string, string][] = [
    ["Total hours", time(total)],
    ...(activities.length > 1 ? activities.map((a): [string, string] => [`   ${a.activity}`, time(a.minutes)]) : []),
    ["Teams", teams || "-"],
    ["Dates", dates.length ? `${dates[0]} to ${dates.at(-1)}` : "No hours in this period"],
  ];
  heading("Summary");
  summary.forEach(([label, value], i) => {
    const lines = wrap(value, WIDTH - 170, 10);
    row((at) => {
      pdf.text(label, LEFT + 8, at, { bold: !label.startsWith(" ") });
      lines.forEach((line, n) => pdf.text(line, LEFT + 160, at + n * 12));
    }, i % 2 ? null : STRIPE, lines.length);
  });
  y += 32;

  const COLUMNS = { date: LEFT + 8, activity: LEFT + 88, team: LEFT + 228, hours: LEFT + WIDTH - 8 };
  const titles = () => row((at) => {
    const style = { bold: true, color: WHITE };
    pdf.text("Date", COLUMNS.date, at, style);
    pdf.text("Activity", COLUMNS.activity, at, style);
    pdf.text("Team", COLUMNS.team, at, style);
    pdf.text("Hours", COLUMNS.hours, at, { ...style, align: "right" });
  }, PURPLE);
  if (work.length) {
    heading("Volunteer activity details");
    titles();
    work.forEach((w, i) => {
      // The total stays with the last session.
      if (y + ROW * (i === work.length - 1 ? 2 : 1) > BOTTOM) {
        pdf.addPage();
        y = 60;
        titles();
      }
      row((at) => {
        pdf.text(w.date, COLUMNS.date, at);
        pdf.text(shorten(w.activity ?? "-", 132, 10), COLUMNS.activity, at);
        pdf.text(shorten(w.team ? `${w.organization} / ${w.team}` : "No valid team", 180, 10), COLUMNS.team, at);
        pdf.text(time(w.minutes), COLUMNS.hours, at, { align: "right" });
      }, i % 2 ? null : STRIPE);
    });
    pdf.box(LEFT, y, WIDTH, 1.5, PURPLE);
    row((at) => {
      pdf.text("Total", COLUMNS.date, at + 1, { bold: true });
      pdf.text(time(total), COLUMNS.hours, at + 1, { bold: true, align: "right" });
    }, null);
  }

  const footer = `Report made on ${made.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}`;
  for (let page = 1; page <= pdf.pageCount; page++) {
    pdf.text(footer, LEFT, PAGE.height - 36, { size: 9, page });
    pdf.text(`Page ${page} of ${pdf.pageCount}`, LEFT + WIDTH, PAGE.height - 36, { size: 9, align: "right", page });
  }
  return pdf;
}
