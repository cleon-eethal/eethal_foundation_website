/** Draws a certificate on its blank design, in the browser. */

import { monthYear, type Certificate } from "./certificates.ts";
import { get } from "./ui.ts";

export const WIDTH = 2000;
export const HEIGHT = 1414;

/** Where the words go, as a part of the width and height: x is the left edge, y the top of the letters. */
interface Layout { hours: [number, number]; from: [number, number]; to: [number, number] }
const ANY: Layout = { hours: [0.3975, 0.6261], from: [0.57, 0.655], to: [0.67, 0.655] };
const LAYOUTS: Record<string, Layout> = {
  "spoken english": { hours: [0.405, 0.615], from: [0.484, 0.672], to: [0.585, 0.672] },
  translation: { hours: [0.405, 0.615], from: [0.485, 0.672], to: [0.585, 0.672] },
};
const NAME_FONT = '"American Typewriter", Cutive, serif'; // Cutive, for computers without the first, is loaded by layouts/portal/list.html
const NAME_WIDTH = 0.76; // the line under the name

export async function readImage(source: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = source;
  await image.decode();
  return image;
}

/** Fetches each blank design once. Falls back to the one for any activity. */
export function designLibrary(): (activity: string | null) => Promise<{ image: HTMLImageElement; key: string }> {
  const keys = get<{ designs: { activity_key: string }[] }>("designs").then(({ designs }) => new Set(designs.map((d) => d.activity_key)));
  const images = new Map<string, Promise<HTMLImageElement>>();
  return async (activity) => {
    const own = (activity ?? "").toLowerCase();
    const key = (await keys).has(own) ? own : "";
    if (!(await keys).has(key)) throw new Error("There is no blank certificate for this yet. Add one under Manage > Certificates.");
    if (!images.has(key)) images.set(key, get<{ image: string }>("designs", { image: "1", activity: key }).then(({ image }) => readImage(image)));
    return { image: await images.get(key)!, key };
  };
}

export async function drawCertificate(blank: CanvasImageSource, designKey: string, name: string, { minutes, first, last }: Certificate, awarded: string): Promise<HTMLCanvasElement> {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [WIDTH, HEIGHT];
  const pen = canvas.getContext("2d")!;
  pen.drawImage(blank, 0, 0, WIDTH, HEIGHT);
  await document.fonts.load(`128px ${NAME_FONT}`, name).catch(() => []);

  const write = (text: string, x: number | "center", y: number, size: number, font: string, color: string, widest = Infinity) => {
    const style = (pixels: number) => font.replace("SIZE", `${pixels}px`);
    pen.font = style(size);
    const baseline = y * HEIGHT + pen.measureText(text).fontBoundingBoxAscent;
    const width = pen.measureText(text).width;
    if (width > widest) pen.font = style((size * widest) / width); // a long name gets smaller letters on the same line
    pen.fillStyle = color;
    pen.fillText(text, x === "center" ? (WIDTH - pen.measureText(text).width) / 2 : x * WIDTH, baseline);
  };
  const layout = LAYOUTS[designKey] ?? ANY;
  const small = "bold SIZE Arial, Helvetica, sans-serif";
  write(name, "center", 0.461, 128, `SIZE ${NAME_FONT}`, "green", NAME_WIDTH * WIDTH);
  write((minutes / 60).toFixed(1), ...layout.hours, 32, small, "black");
  write(monthYear(first), ...layout.from, 32, small, "black");
  write(monthYear(last), ...layout.to, 32, small, "black");
  write(monthYear(awarded), "center", 0.8804, 40, small, "blue");
  return canvas;
}

export const toJpeg = (canvas: HTMLCanvasElement, quality = 0.92) => new Promise<Blob>((resolve, reject) =>
  canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The browser could not make the image"))), "image/jpeg", quality));
