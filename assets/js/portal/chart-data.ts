/** Arithmetic behind the charts, kept apart from the drawing so it can be tested. */

/** Minutes for one volunteer in one team, in one month (YYYY-MM) or on one day (YYYY-MM-DD). */
export interface ChartRow { period: string; person_id: string; team_id: string | null; minutes: number }

/** Days for a short range, months for anything longer or open-ended. */
export function periodSize(from: string, to: string): "day" | "month" {
  return from && to && (Date.parse(to) - Date.parse(from)) / 86_400_000 <= 62 ? "day" : "month";
}

/** Every month or day from the first to the last with hours, so that breaks show as gaps. */
export function allPeriods(rows: ChartRow[]): string[] {
  if (!rows.length) return [];
  const found = rows.map((r) => r.period).sort();
  const last = found[found.length - 1];
  const length = last.length;
  const date = new Date(length === 7 ? `${found[0]}-01` : found[0]);
  const periods: string[] = [];
  for (;;) {
    const period = date.toISOString().slice(0, length);
    if (period > last) return periods;
    periods.push(period);
    if (length === 7) date.setUTCMonth(date.getUTCMonth() + 1);
    else date.setUTCDate(date.getUTCDate() + 1);
  }
}

/** Total minutes for each key. */
export function sumBy<K>(rows: ChartRow[], key: (row: ChartRow) => K): Map<K, number> {
  const sums = new Map<K, number>();
  for (const row of rows) sums.set(key(row), (sums.get(key(row)) ?? 0) + row.minutes);
  return sums;
}

/** The smallest of 1, 2, 5, 10, 20, 50... that covers max in the given number of steps. */
export function niceStep(max: number, steps: number): number {
  for (let power = 1; ; power *= 10) {
    for (const digit of [1, 2, 5]) if (digit * power * steps >= max) return digit * power;
  }
}

/** Evenly spaced axis values from 0 to at least max. */
export function ticks(max: number, steps = 4): number[] {
  const step = niceStep(max, steps);
  return Array.from({ length: Math.max(1, Math.ceil(max / step)) + 1 }, (_, i) => i * step);
}

/** How many values fall in each range. A range includes its start but not its end. */
export function histogram(values: number[]): { from: number; to: number; count: number }[] {
  if (!values.length) return [];
  const max = Math.max(...values);
  const step = niceStep(max, 8);
  const ranges = Array.from({ length: Math.floor(max / step) + 1 }, (_, i) => ({ from: i * step, to: (i + 1) * step, count: 0 }));
  for (const value of values) ranges[Math.floor(value / step)].count++;
  return ranges;
}
