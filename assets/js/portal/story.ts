/** Finds the story in the text of a StoryWeaver PDF. */

/** level is 0 if the PDF does not say. */
export interface Story { title: string; level: number; description: string; pages: { page: string; english: string }[] }

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** texts holds the text of each PDF page. The cover is page 1, and the credits and back cover come after the story. */
export function readStory(texts: string[]): Story {
  const credits = texts.findIndex((text) => /^\s*This book was made possible by/.test(text));
  if (credits < 2) throw new Error("This does not look like a story PDF from StoryWeaver.");
  const title = oneLine(texts[0].split(/\b(?:Original Publisher|Authors?)\s*:/)[0]);
  const pages = texts.slice(1, credits).map((text, i) => ({ page: String(i + 2), english: oneLine(text.replace(/\s*\d+\s*\/\s*\d+\s*$/, "")) }));
  // The back cover says "(English)", the title, the description, then this.
  const back = oneLine(texts.slice(credits + 1).join(" "));
  let description = /\(English\)\s*(.*?)\s*Pratham Books goes digital/.exec(back)?.[1] ?? "";
  if (description.startsWith(title)) description = description.slice(title.length).trim();
  const level = Number(/This is a Level ([1-4])\b/.exec(back)?.[1] ?? 0);
  return { title, level, description, pages: pages.filter(({ english }) => english) }; // some pages are only a picture
}

/** "353006-fruit-cocktail.pdf" is story 353006. Browsers add " (1)" to a second download. */
export function linkFromFile(name: string): string {
  const slug = /^(\d+-[\w-]+?)(?:\s*\(\d+\))?\.pdf$/i.exec(name)?.[1];
  return slug ? `https://storyweaver.org.in/en/stories/${slug}` : "";
}

/** The number StoryWeaver gives a story, which stays the same however its link is written. */
export const storyNumber = (link: string) => /\/stories\/(?:SW-)?(\d+)/i.exec(link)?.[1] ?? "";
