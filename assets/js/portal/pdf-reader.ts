/** Reads the text of a PDF. Large, so it is a file of its own that loads only when a PDF is chosen. */

import { getDocument } from "pdfjs-dist";
// @ts-expect-error It has no types. Loading it here lets the reader run without a second file.
import * as worker from "pdfjs-dist/build/pdf.worker.min.mjs";

(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;

/** One text for each page, with the line breaks as printed. */
export async function readPdf(file: Blob): Promise<string[]> {
  const loading = getDocument({ data: new Uint8Array(await file.arrayBuffer()), verbosity: 0 });
  try {
    const pdf = await loading.promise;
    const pages: string[] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const { items } = await (await pdf.getPage(number)).getTextContent();
      pages.push(items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : "")).join(""));
    }
    return pages;
  } finally {
    await loading.destroy();
  }
}
