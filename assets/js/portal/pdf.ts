/** Writes a simple PDF: letter-size pages with text, lines and filled boxes. Measurements are points from the top left. */

export const PAGE = { width: 612, height: 792 };
type Color = [number, number, number];

// How wide Helvetica's letters are, from space to ~, in thousandths of the text size.
const WIDTHS = ("278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 "
  + "667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 "
  + "556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584").split(" ").map(Number);
export const textWidth = (text: string, size: number) => [...text].reduce((total, c) => total + (WIDTHS[c.charCodeAt(0) - 32] ?? 600), 0) * size / 1000;

/** Text as the built-in fonts store it. Refuses letters they do not have, rather than printing a name wrongly. */
function encode(text: string): string {
  return [...text.replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"')].map((c) => {
    const code = c.codePointAt(0)!;
    if ((code < 32 || code > 126) && (code < 160 || code > 255)) throw new Error(`The PDF report cannot show “${c}”, in “${text}”`);
    return code > 126 ? `\\${code.toString(8)}` : /[\\()]/.test(c) ? `\\${c}` : c;
  }).join("");
}

export class Pdf {
  private pages: string[][] = [[]];
  private title: string;
  constructor(title: string) { this.title = title; }

  addPage(): void { this.pages.push([]); }
  get pageCount(): number { return this.pages.length; }

  text(text: string, x: number, y: number, { size = 10, bold = false, color = [0, 0, 0] as Color, align = "left", page = this.pages.length } = {}): void {
    const left = align === "left" ? x : x - textWidth(text, size) / (align === "center" ? 2 : 1);
    this.pages[page - 1].push(`BT /${bold ? "B" : "R"} ${size} Tf ${color.join(" ")} rg ${left.toFixed(2)} ${(PAGE.height - y).toFixed(2)} Td (${encode(text)}) Tj ET`);
  }

  box(x: number, y: number, width: number, height: number, color: Color): void {
    this.pages.at(-1)!.push(`${color.join(" ")} rg ${x} ${(PAGE.height - y - height).toFixed(2)} ${width} ${height} re f`);
  }

  toBlob(): Blob {
    const kids = this.pages.map((_, i) => `${5 + i * 2} 0 R`).join(" ");
    const objects = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      `<< /Type /Pages /Kids [${kids}] /Count ${this.pages.length} >>`,
      "<< /Font << /R << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >> /B << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >> >> >>",
      `<< /Title (${encode(this.title)}) /Author (EETHAL Foundation) >>`,
      ...this.pages.flatMap((page, i) => {
        const content = page.join("\n");
        return [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Resources 3 0 R /Contents ${6 + i * 2} 0 R >>`,
          `<< /Length ${content.length} >>\nstream\n${content}\nendstream`];
      }),
    ];
    // Everything is plain ASCII, so a letter is a byte.
    let file = "%PDF-1.4\n";
    const at = objects.map((object, i) => {
      const start = file.length;
      file += `${i + 1} 0 obj\n${object}\nendobj\n`;
      return start;
    });
    const table = file.length;
    file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`
      + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${table}\n%%EOF\n`;
    return new Blob([file], { type: "application/pdf" });
  }
}
