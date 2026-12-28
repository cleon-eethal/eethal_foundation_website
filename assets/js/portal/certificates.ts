/** What a volunteer did in a period, and which certificates that earns. Drawing is in certificate-image.ts. */

export interface Work { date: string; organization: string | null; team: string | null; activity: string | null; minutes: number }
export interface Sum { minutes: number; first: string; last: string }
/** activity is null on the certificate for everything together. */
export interface Certificate extends Sum { activity: string | null }

const sum = (work: Work[]): Sum => ({
  minutes: work.reduce((total, w) => total + w.minutes, 0),
  first: work.reduce((date, w) => (w.date < date ? w.date : date), work[0].date),
  last: work.reduce((date, w) => (w.date > date ? w.date : date), work[0].date),
});

/** Hours by activity, most first. Hours without a valid team have no activity, so they are left out. */
export function byActivity(work: Work[]): (Sum & { activity: string })[] {
  const activities = [...new Set(work.flatMap((w) => (w.activity ? [w.activity] : [])))];
  return activities.map((activity) => ({ activity, ...sum(work.filter((w) => w.activity === activity)) }))
    .sort((a, b) => b.minutes - a.minutes || a.activity.localeCompare(b.activity));
}

/** One activity earns its own certificate. Several earn one for everything, then one each. */
export function earned(work: Work[]): Certificate[] {
  if (!work.length) return [];
  const each = byActivity(work);
  return each.length === 1 && work.every((w) => w.activity) ? each : [{ activity: null, ...sum(work) }, ...each];
}

/** "2025-03-09" is "Mar 2025". */
export const monthYear = (date: string) => `${"Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;

/** A name that every computer accepts in a file name. */
export const fileName = (...parts: string[]) => parts.join(" ").replace(/[/\\:*?"<>|\s]+/g, "_").replace(/^_+|_+$/g, "");
